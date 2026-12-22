"use strict";
const app = document.querySelector("#app"), notice = document.querySelector("#notice");
const labels = {pass:"通过", fail:"未通过", pending:"待人工", error:"错误", running:"运行中", complete:"已完成"};
const phases = {process:"过程评测", outcome:"结果评测"};
let generation = 0, timer;
const num = n => n == null ? "—" : n.toFixed(2);
const pct = n => n == null ? "—" : (n * 100).toFixed(1) + "%";
const id = s => encodeURIComponent(s);
const pretty = x => JSON.stringify(x, null, 2);
const isCurrent = n => generation === n;
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (["checked", "disabled", "value", "selected"].includes(k)) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const child of children.flat(Infinity)) if (child != null) node.append(child);
  return node;
}
const card = (...items) => el("section", {class:"paper"}, ...items);
const pill = s => el("span", {class:"pill " + s}, labels[s] || s);
const row = (...items) => el("div", {class:"row"}, ...items);
const muted = s => el("p", {class:"muted"}, s);
let fieldSeq = 0;
const field = (label, control) => {
  if (!control.id) control.id = "control-" + (++fieldSeq);
  return el("div", {class:"field"}, el("label", {for:control.id}, label), control);
};
const input = (value="", options={}) => el("input", {...options, value});
const text = (value="", cls="") => el("textarea", {class:cls, value, spellcheck:"false"});
const select = (options, value=options[0]?.[0]) => {
  const n = el("select", {}, options.map(([v, name]) => el("option", {value:v}, name)));
  if (value != null) n.value = value;
  return n;
};
const guarded = fn => async e => {
  const button = e.currentTarget;
  button.disabled = true;
  try { await fn(e); } catch (err) { message(err.message, true); }
  finally { button.disabled = false; }
};
const btn = (name, fn, primary=false) => el("button", {type:"button", class:primary?"primary":"", onclick:guarded(fn)}, name);
function message(s="", bad=false) {
  notice.hidden = !s;
  notice.textContent = s;
  notice.className = bad?"bad":"";
}
async function api(path, data) {
  const res = await fetch("/api/" + path, data === undefined ? {} : {
    method:"POST", headers:{"Content-Type":"application/json","X-Crucible":"local"}, body:JSON.stringify(data)
  });
  const json = await res.json();
  if (!res.ok) throw Error(json.error || "请求失败");
  return json;
}
function table(head, rows) {
  return el("div", {class:"scroll"}, el("table", {},
    el("thead", {}, el("tr", {}, head.map(v=>el("th",{scope:"col"},v)))),
    el("tbody", {}, rows.map(r=>el("tr",{},r.map(v=>el("td",{},v)))))));
}
function editor(info, dataset) {
  const value = text(pretty(info), "json");
  return {node:card(el("h2",{},dataset?"用例 JSON":"完整配置 JSON"),
    muted(dataset?"每条用例含 ID、任务、标签；可配置预期、基线产物和离线回放。":"可粘贴完整配置；保存按钮以当前打开的编辑模式为准。"),
    field(dataset?"用例列表":"评测配置",value)), read:()=>JSON.parse(value.value)};
}
function downloadJson(name,data) {
  const url=URL.createObjectURL(new Blob([pretty(data)+"\n"],{type:"application/json"}));
  const a=el("a",{href:url,download:name});document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function tags(values) { return values.map(t=>el("span",{class:"tag"},t)); }
function scoreTable(rows) {
  const metrics=[...new Set(rows.flatMap(r=>Object.keys(r.summary.metrics)))];
  const ranked=[...rows].sort((a,b)=>(b.summary.pass_rate??-1)-(a.summary.pass_rate??-1)||(b.summary.average??-1)-(a.summary.average??-1));
  const best=ranked.find(r=>r.summary.pending===0&&r.summary.error===0&&r.summary.completed===r.summary.total&&r.summary.pass_rate!=null);
  return table(["模型","通过率","平均分","P95 ms","平均 Token","异常 / 待审",...metrics],ranked.map(r=>{
    const s=r.summary;
    return [row(el("a",{href:"#report/"+id(r.id)},r.model),best&&r.id===best.id?el("span",{class:"tag"},"最佳"):null),
      row(pct(s.pass_rate),s.pass_rate!=null?el("progress",{class:"chartbar",max:1,value:s.pass_rate}):null),
      num(s.average),num(s.p95_ms),num(s.average_tokens),s.error+" / "+s.pending,
      ...metrics.map(m=>s.metrics[m]?num(s.metrics[m].average):"—")];
  }));
}
function datasetBoard(groups) {
  const body=el("div");
  if(!groups.length)return card(el("h2",{},"模型表现"),muted("当前数据集版本没有已完成的评测。运行后，这里会显示模型横向结果。"));
  const cohort=select(groups.map(g=>[g.id,g.suite+" · "+g.case_count+" 用例 × "+g.repeats+" 轮 · "+g.executor+" · "+g.suite_version.slice(0,6)]));cohort.setAttribute("aria-label","对比口径");
  function show(){
    const g=groups.find(x=>x.id===cohort.value);
    body.replaceChildren(scoreTable(g.rows),muted("每个模型显示同组最新完成的一次运行；通过率按已评分试验计算。耗时比较需保持并发与调度一致。"));
  }
  cohort.addEventListener("change",show);show();
  return card(el("div",{class:"toolbar"},el("h2",{},"模型表现"),el("div",{class:"row"},mutedInline("对比口径"),cohort)),body);
}
async function datasetsPage(selected,stamp) {
  const list=await api("datasets");
  if(!isCurrent(stamp))return;
  const picked=selected||list[0]?.id||"~new";
  let item=picked==="~new"?{id:"",name:"",description:"",cases:[]} : await api("datasets/"+id(picked));
  if(!isCurrent(stamp))return;
  const groups=picked==="~new"?[]:await api("datasets/"+id(picked)+"/leaderboard");
  if(!isCurrent(stamp))return;
  const content=el("div"),side=el("aside",{class:"sidebar","aria-label":"数据集列表"},
    btn("＋ 新建数据集",()=>{location.hash="datasets/~new";},true),
    list.map(r=>el("button",{type:"button","aria-pressed":String(r.id===picked),onclick:()=>{location.hash="datasets/"+id(r.id);}},r.name,el("small",{},r.cases+" 个用例"))));
  app.replaceChildren(el("div",{class:"layout"},side,content));
  function display(){
    const search=input("",{type:"search",placeholder:"搜索名称 / ID / 标签","aria-label":"筛选用例"});
    const caseList=el("div");
    function draw(){
      const q=search.value.toLowerCase().trim();
      const filtered=item.cases.filter(c=>[c.id,c.name,c.prompt,...(c.tags||[])].join(" ").toLowerCase().includes(q));
      caseList.replaceChildren(...filtered.map(c=>el("details",{},el("summary",{},el("span",{class:"case-title"},c.name||c.id,mutedInline(c.id),tags(c.tags||[]))),
        el("div",{class:"case-editor"},el("h3",{},"任务指令"),el("pre",{},c.prompt),
          ...[["输入",c.input],["预期",c.expected],["基线产物",c.baseline]].filter(x=>x[1]&&Object.keys(x[1]).length).map(([label,value])=>el("details",{},el("summary",{},label),el("pre",{},pretty(value)))),
          muted("回放模型："+(Object.keys(c.replay||{}).join(" / ")||"未设置"))))),
        ...(filtered.length?[]:[muted("没有匹配用例。")]));
    }
    search.addEventListener("input",draw);draw();
    content.replaceChildren(el("div",{class:"toolbar data-head"},el("div",{},el("h1",{},item.name),muted(item.description||"")),row(
      btn("导出 JSON",()=>downloadJson(item.id+".json",item)),
      btn("编辑",()=>edit()),el("a",{href:"#run?dataset="+id(item.id),class:"primary-link"},"运行此数据集"))),
      datasetBoard(groups),
      card(el("div",{class:"toolbar case-list-head"},el("h2",{},"测试用例（"+item.cases.length+" 道题）"),el("div",{class:"field"},search)),
      caseList));
  }
  function edit(initial=item){
    const slug=input(initial.id,{disabled:picked!=="~new",placeholder:"dataset-v1"});
    const name=input(initial.name,{placeholder:"数据集名称"});
    const desc=text(initial.description||"");
    const entries=[],listNode=el("div");
    const raw=text("","json");
    const pane=el("div");
    let mode="form";
    function addCase(c,open=false){
      const cid=input(c.id||"",{placeholder:"case-id"}), title=input(c.name||""), tag=input((c.tags||[]).join(", "));
      const prompt=text(c.prompt||"");
      const payloads=["input","expected","baseline","replay"].map(k=>[k,text(pretty(c[k]||{}),"json")]);
      const entry={};
      const heading=el("span",{class:"case-title"},c.name||c.id||"新用例");
      title.addEventListener("input",()=>{heading.textContent=title.value||cid.value||"新用例"});
      cid.addEventListener("input",()=>{if(!title.value)heading.textContent=cid.value||"新用例"});
      const detail=el("details",{},el("summary",{},heading),el("div",{class:"case-editor"},
        el("div",{class:"fields"},field("用例 ID",cid),field("用例名称",title),field("标签（逗号分隔）",tag)),
        field("任务 Prompt",prompt),
        ...payloads.map(([k,v])=>el("details",{},el("summary",{},({input:"输入数据",expected:"预期答案与评分材料",baseline:"基线文件",replay:"模型回放数据"})[k]),field(k+" JSON",v))),
        btn("移除此用例",()=>{entries.splice(entries.indexOf(entry),1);detail.remove();})));
      detail.open=open;
      entry.node=detail;entry.read=()=>({...c,id:cid.value,name:title.value||cid.value,prompt:prompt.value,
        tags:tag.value.split(",").map(t=>t.trim()).filter(Boolean),
        ...Object.fromEntries(payloads.map(([k,v])=>[k,JSON.parse(v.value)]))});
      entries.push(entry);listNode.append(detail);
    }
    initial.cases.forEach(c=>addCase(c));
    if(!entries.length)addCase({id:"case-1"},true);
    const form=el("div",{},card(el("h2",{},"基础信息"),el("div",{class:"fields"},field("数据集 ID",slug),field("名称",name)),field("说明",desc)),
      card(el("div",{class:"toolbar"},el("h2",{},"测试用例"),btn("＋ 添加用例",()=>addCase({},true))),listNode));
    const readForm=()=>({...initial,id:slug.value,name:name.value,description:desc.value,cases:entries.map(e=>e.read())});
    const read=()=>mode==="form"?readForm():JSON.parse(raw.value);
    const save=btn("保存数据集",async()=>{
      const data=read();
      if(picked!=="~new"&&data.id!==picked)throw Error("不能改变已有数据集 ID");
      const saved=await api("datasets",data);
      if(saved.id!==picked)location.hash="datasets/"+id(saved.id);
      else {item=saved;await route();message("数据集已保存");}
    },true);
    const file=el("input",{type:"file",accept:"application/json,.json","aria-label":"导入数据集 JSON"});
    file.addEventListener("change",async()=>{
      try{
        if(!file.files[0])return;
        if(file.files[0].size>2_000_000)throw Error("文件超过 2 MB");
        const next=JSON.parse(await file.files[0].text());
        if(!Array.isArray(next.cases))throw Error("数据集必须包含 cases 列表");
        if(picked!=="~new"&&next.id!==picked)throw Error("不能改变已有数据集 ID");
        edit(next);
      }catch(e){message(e.message,true);}
    });
    const toggle=btn("表单 / JSON",()=>{
      if(mode==="form"){raw.value=pretty(readForm());mode="json";pane.replaceChildren(card(field("完整数据集 JSON",raw)));}
      else {const next=read();if(!Array.isArray(next.cases))throw Error("数据集必须包含 cases 列表");edit(next);}
    });
    pane.append(form);
    content.replaceChildren(el("div",{class:"toolbar data-head"},el("h1",{},picked==="~new"?"新建数据集":"编辑数据集"),row(toggle)),
      pane,el("div",{class:"savebar"},row(field("导入 JSON",file),btn("取消",()=>{if(picked==="~new")location.hash="datasets";else display();})),save));
  }
  if(picked==="~new")edit();else display();
}
function structuredRules(ev) {
  if(!ev.rulesDraft)ev.rulesDraft=(ev.rules||[{field:ev.phase==="process"?"steps":"answer",op:"exists"}]).map(r=>({
    field:r.field,op:r.op,source:"expected" in r?"expected":"value",
    raw:"expected" in r?r.expected:("value" in r?pretty(r.value):""),weight:r.weight??1
  }));
  const node=el("div",{class:"rule-list"});
  function draw(){
    node.replaceChildren(...ev.rulesDraft.map((r,i)=>{
      const f=input(r.field,{placeholder:ev.phase==="process"?"tools / steps / tokens":"answer / artifacts / diff"});
      const op=select([["eq","等于"],["contains","包含"],["exists","存在"],["lte","≤"],["gte","≥"],["subset","包含全部"]],r.op);
      const source=select([["value","固定值"],["expected","用例预期"]],r.source);
      const raw=input(r.raw,{placeholder:r.source==="expected"?"expected 路径":"JSON 值，例如 3 或 \"done\""});
      const w=input(r.weight,{type:"number",min:0.000001,max:1000,step:"any"});
      f.addEventListener("input",()=>r.field=f.value);
      op.addEventListener("change",()=>{r.op=op.value;draw();});
      source.addEventListener("change",()=>{r.source=source.value;raw.placeholder=r.source==="expected"?"expected 路径":"JSON 值";});
      raw.addEventListener("input",()=>r.raw=raw.value);
      w.addEventListener("input",()=>r.weight=w.valueAsNumber);
      source.disabled=raw.disabled=r.op==="exists";w.disabled=ev.type!=="rubric";
      return el("div",{class:"rule-row"},field("字段",f),field("规则",op),field("目标来源",source),field("目标值",raw),field("权重",w),
        btn("移除",()=>{ev.rulesDraft.splice(i,1);draw();}));
    }),btn("＋ 添加规则",()=>{ev.rulesDraft.push({field:ev.phase==="process"?"steps":"answer",op:"exists",source:"value",raw:"",weight:1});draw();}));
  }
  draw();return node;
}
function rulesFrom(drafts) {
  return drafts.map(r=>{const out={field:r.field,op:r.op,weight:r.weight};
    if(r.op!=="exists")out[r.source]=r.source==="expected"?r.raw:JSON.parse(r.raw);
    return out;
  });
}
async function documents(kind, selected, stamp) {
  const dataset = kind === "datasets", title = dataset?"数据集":"评测配置";
  const [list, collections, settings] = await Promise.all([api(kind), dataset?Promise.resolve([]):api("datasets"),api("settings")]);
  if (!isCurrent(stamp)) return;
  const picked = selected || list[0]?.id || "~new";
  let item = picked === "~new" ? (dataset ?
    {id:"",name:"",cases:[{id:"example",name:"示例用例",prompt:"请返回 OK",tags:["example"],expected:{answer:"OK"},replay:{"demo-balanced":{answer:"OK",trace:[]}}}]} :
    {id:"",name:"",dataset:collections[0]?.id || "",instruction:"",evaluators:[{id:"answer",phase:"outcome",type:"assert",threshold:1,rules:[{field:"answer",op:"eq",expected:"answer"}]}]}) :
    await api(kind+"/"+id(picked));
  if (!isCurrent(stamp)) return;
  const slug = input(item.id, {placeholder:"example-v1", disabled:picked !== "~new"}), name = input(item.name);
  const description = dataset ? text(item.description || "") : text(item.instruction || "");
  const ds = select(collections.map(r=>[r.id,r.name]), item.dataset);
  const editPane = el("div");
  const baseDefaults={executor:"replay",model:"demo-balanced",repeats:1,workers:4,schedule:"rounds"};
  const defaults={...baseDefaults,...item.run_defaults};
  const defaultExec=select([["replay","离线回放"],["http","HTTP Agent"]],defaults.executor);
  const defaultModel=input(defaults.model);
  const defaultRepeat=input(defaults.repeats,{type:"number",min:1,max:50,step:1});
  const defaultWorkers=input(defaults.workers,{type:"number",min:1,max:32,step:1});
  const defaultSchedule=select([["rounds","逐轮执行"],["pool","统一并发池"]],defaults.schedule);
  let read;
  let evaluators = !dataset ? structuredClone(item.evaluators) : null;
  let mode = dataset ? "fields" : "cards";
  let advanced;
  function configCards() {
    const boxes = evaluators.map((ev,index)=>{
      const eid = input(ev.id);
      const phase = select(Object.entries(phases), ev.phase);
      const type = select([["assert","断言"],["rubric","加权评分"],["script","脚本插件"],["llm-judge","LLM 裁判"],["manual","人工复核"],["screenshot","PNG 像素对比"]],ev.type);
      const threshold = input(ev.threshold??1,{type:"number",min:0,max:1,step:"any"});
      const weight = input(ev.weight??1,{type:"number",min:0.000001,max:1000,step:"any"});
      const extra = el("div");
      function renderExtra() {
        const typ = ev.type;
        const fields = [];
        const add = (title, elem, onInput) => {elem.addEventListener("input",onInput);fields.push(field(title,elem));};
        if (typ==="assert" || typ==="rubric") {
          fields.push(el("h3",{},"断言规则"),structuredRules(ev));
        }
        if (typ==="llm-judge") {
          const p = text(ev.prompt || ""), m = input(ev.model || "default");
          add("裁判 Prompt",p,()=>{ev.prompt=p.value;});
          const promptFile=el("input",{type:"file",accept:".md,.txt,text/markdown,text/plain","aria-label":"导入裁判 Prompt 文件"});
          promptFile.addEventListener("change",async()=>{try {
            const file=promptFile.files[0];if(!file)return;
            if(file.size>100000)throw Error("Prompt 文件超过 100 KB");
            ev.prompt=await file.text();p.value=ev.prompt;
          }catch(e){message(e.message,true);}});
          fields.push(field("或导入本地 .md / .txt 模板",promptFile));
          add("裁判模型",m,()=>{ev.model=m.value;});
          fields.push(muted(settings.judge?"裁判 HTTP 适配器已配置。":"裁判未连接；运行前需配置 CRUCIBLE_JUDGE_URL。"));
        }
        if (typ==="script") {
          const plug = input(ev.plugin || "",{list:"plugins-"+index,placeholder:"输入或选择已注册的插件"});
          add("本地插件 ID",plug,()=>{ev.plugin=plug.value;});
          fields.push(el("datalist",{id:"plugins-"+index},settings.plugins.map(v=>el("option",{value:v}))),
            muted(settings.plugins.length?"已注册："+settings.plugins.join(" / "):"当前未注册评分插件，需在启动时使用 --plugin。"));
        }
        if (typ==="screenshot") {
          const shot=input(ev.screenshot || ""), ref=input(ev.reference || "");
          const tolerance=input(ev.tolerance??0,{type:"number",min:0,max:255,step:1});
          add("实际截图路径",shot,()=>{ev.screenshot=shot.value;});
          add("参考截图路径（留空同名）",ref,()=>{if(ref.value) ev.reference=ref.value;else delete ev.reference;});
          add("像素容差（0–255）",tolerance,()=>{ev.tolerance=tolerance.valueAsNumber;});
        }
        if (ev.phase==="outcome") {
          const paths = input((ev.artifact_paths || []).join(", "),{placeholder:"留空代表全部；用逗号分隔"});
          const diff = el("input",{type:"checkbox",checked:ev.include_diff ?? ev.artifact_paths == null,
            onchange:()=>{ev.include_diff=diff.checked;}});
          add("指定产物路径",paths,()=>{
            const vals=paths.value.split(",").map(p=>p.trim()).filter(Boolean);
            if(vals.length) ev.artifact_paths=vals; else delete ev.artifact_paths;
          });
          const answer=el("input",{type:"checkbox",checked:ev.include_answer??true,
            onchange:()=>{ev.include_answer=answer.checked;}});
          fields.push(el("label",{class:"case"},diff,"包含产物 diff"),
            el("label",{class:"case"},answer,"允许评估器读取最终回答"));
          if (typ==="llm-judge" || typ==="script") {
            const shots=input((ev.screenshot_paths||[]).join(", "),{placeholder:"留空不传图；用逗号分隔"});
            add("允许裁判读取的截图",shots,()=>{ev.screenshot_paths=shots.value.split(",").map(s=>s.trim()).filter(Boolean);});
          }
        }
        extra.replaceChildren(...fields);
      }
      eid.addEventListener("input",()=>{ev.id=eid.value;});
      threshold.addEventListener("input",()=>{ev.threshold=threshold.valueAsNumber;});
      weight.addEventListener("input",()=>{ev.weight=weight.valueAsNumber;});
      phase.addEventListener("change",()=>{ev.phase=phase.value;configCards();});
      type.addEventListener("change",()=>{ev.type=type.value;renderExtra();});
      renderExtra();
      return [ev.phase, el("div",{class:"paper evaluation-card"},el("div",{class:"fields"},field("名称 / ID",eid),field("类型",type),
        field("阶段",phase),field("通过阈值",threshold),field("权重",weight)),extra,btn("删除评估器",()=>{
          evaluators.splice(index,1);configCards();
        }))];
    });
    read=()=>({...item,id:slug.value,name:name.value,dataset:ds.value,instruction:description.value,run_defaults:{executor:defaultExec.value,model:defaultModel.value,
      repeats:defaultRepeat.valueAsNumber,workers:defaultWorkers.valueAsNumber,schedule:defaultSchedule.value},evaluators:evaluators.map(ev=>{
      const {rulesDraft,...out}=ev;
      if (["assert","rubric"].includes(ev.type)) out.rules=rulesDraft?rulesFrom(rulesDraft):ev.rules || [{field:ev.phase==="process"?"steps":"answer",op:"exists"}];
      return out;
    })});
    editPane.replaceChildren(card(el("h2",{},"基础"),el("div",{class:"fields"},field("配置 ID",slug),field("评测名称",name),field("默认数据集",ds)),field("公共任务指令",description),muted("对每条用例的 Prompt 统一添加任务指令。")),
      card(el("h2",{},"默认运行参数"),el("div",{class:"fields"},field("默认执行器",defaultExec),field("执行模型",defaultModel),field("重复次数",defaultRepeat),field("并发数",defaultWorkers),field("重复调度",defaultSchedule)),
        muted("运行时允许覆盖；CLI 与 Web 使用相同默认值。HTTP Agent 的隔离由外部执行器负责。")),
      ...Object.entries(phases).map(([key,title])=>el("section",{},el("h2",{},title),
        muted(key==="process"?"工具调用、步骤、Token 和耗时。":"答案、文件内容和 diff；不把执行轨迹交给结果裁判。"),
        boxes.filter(x=>x[0]===key).map(x=>x[1]), btn("＋ 添加"+title+"器",()=>{
          let idx=evaluators.length+1;
          while(evaluators.some(ev=>ev.id==="check-"+idx)) idx++;
          evaluators.push({id:"check-"+idx,type:"assert",phase:key,threshold:1});
          configCards();
        }))));
  }
  function present() {
    if (dataset) {
      const cases=editor(item.cases,true);
      editPane.replaceChildren(card(el("h2",{},"数据集信息"),el("div",{class:"fields"},field("数据集 ID",slug),field("名称",name)),field("说明",description),
        row(pill(item.cases.length+" 个用例"), el("a",{href:"#run?dataset="+id(item.id)},"用此数据集运行"),el("a",{href:"#history?dataset="+id(item.id)},"查看历史与模型对比"))),
        card(el("h2",{},"用例浏览"),...item.cases.map(c=>el("details",{},el("summary",{},c.name||c.id+" ",mutedInline(" · "+c.id+" "+(c.tags||[]).join(" / "))),el("pre",{},c.prompt)))),
        cases.node);
      read=()=>({...item,id:slug.value,name:name.value,description:description.value,cases:cases.read()});
    } else if (mode==="cards") configCards();
    else {advanced=editor(item,false);editPane.replaceChildren(advanced.node);read=advanced.read;}
  }
  const content = el("div",{},el("div",{class:"toolbar data-head"},el("h1",{},item.name||"新建评测配置"),mutedInline("评测机配置")),editPane,
    el("div",{class:"savebar"},row(!dataset ? btn("切换：表单 / JSON",()=>{const next=read();
        if (!Array.isArray(next.evaluators)) throw Error("评估器必须是列表");
        if (picked!=="~new" && next.id!==picked) throw Error("不能在编辑模式修改已有配置 ID");
        item=next;slug.value=item.id;name.value=item.name;ds.value=item.dataset;
        description.value=item.instruction||"";evaluators=structuredClone(item.evaluators);
        const d={...baseDefaults,...item.run_defaults};
        defaultExec.value=d.executor;defaultModel.value=d.model;defaultRepeat.value=d.repeats;
        defaultWorkers.value=d.workers;defaultSchedule.value=d.schedule;
        mode=mode==="cards"?"json":"cards";present();}) : null,
      btn("保存"+title,async()=>{
        const data=read();
        if(picked!=="~new" && data.id!==picked) throw Error("不能在编辑模式修改已有配置 ID");
        const saved=await api(kind,data);
        if (saved.id!==picked) location.hash=kind+"/"+id(saved.id);
        else message(title+"已保存");
      },true), !dataset && picked!=="~new" ? el("a",{href:"#run?suite="+id(picked)},"运行此配置") : null,btn("导出 JSON",()=>downloadJson((slug.value||"suite")+".json",read())))));
  const side=el("aside",{class:"sidebar","aria-label":title},
    btn("＋ 新建"+title,()=>{location.hash=kind+"/~new";},true),
    list.map(r=>el("button",{type:"button","aria-pressed":String(picked===r.id),onclick:()=>{location.hash=kind+"/"+id(r.id);}},r.name)));
  app.replaceChildren(el("div",{class:"layout"},side,content));
  present();
}
function mutedInline(s) { return el("small",{},s); }
function muteScope(dataset) { return muted(dataset?"维护任务和预期，预期不会发送给执行 Agent。":"配置两阶段评测。同一份配置可从 CLI 或 Web 发起运行。"); }
async function runPage(params, stamp) {
  const [suites,datasets,settings,history] = await Promise.all([api("suites"),api("datasets"),api("settings"),api("runs")]);
  if (!isCurrent(stamp)) return;
  if (!suites.length || !datasets.length) throw Error("先创建数据集与评测配置。");
  const suite=select(suites.map(x=>[x.id,x.name]),params.get("suite")||suites[0].id);
  const dataset=select(datasets.map(x=>[x.id,x.name]));
  const executor=select([["replay","离线回放"],["http",settings.http?"HTTP Agent":"HTTP Agent（未配置）"]]);
  const model=input("",{list:"models",placeholder:"选择或输入模型标识"}), models=el("datalist",{id:"models"});
  const repeat=input(1,{type:"number",min:1,max:50,step:1}),workers=input(4,{type:"number",min:1,max:32,step:1});
  const schedule=select([["rounds","一轮一轮跑"],["pool","统一并发池"]]);
  const search=input("",{type:"search",placeholder:"搜索名称 / ID / 标签","aria-label":"筛选用例"});
  const casesNode=el("div",{class:"checks"}),selection=el("small"),summary=el("dl"),total=el("div",{class:"run-total"}),context=el("div",{class:"subtle-box"}),adaptersNote=el("p",{class:"muted"});
  let cases=[],chosen=new Set(),version=0, config=null,loading=true;
  const checkAll=el("input",{type:"checkbox","aria-label":"全选用例"});
  function visible(){
    const q=search.value.toLowerCase().trim();
    return cases.filter(c=>[c.id,c.name,...(c.tags||[])].join(" ").toLowerCase().includes(q));
  }
  function updateCount(){
    const n=chosen.size*(repeat.valueAsNumber||0),subset=visible();
    selection.textContent=chosen.size+" / "+cases.length+" 个用例";
    checkAll.checked=subset.length>0&&subset.every(c=>chosen.has(c.id));
    checkAll.indeterminate=!checkAll.checked&&subset.some(c=>chosen.has(c.id));
    total.textContent=String(n)+" 次试验";
    const groups=config?.evaluators||[], proc=groups.filter(e=>e.phase==="process").length,out=groups.length-proc;
    summary.replaceChildren(...[
      ["用例",chosen.size+" / "+cases.length],["轮次","× "+(repeat.value||"—")],["并发",workers.value||"—"],
      ["调度",schedule.value==="rounds"?"一轮一轮跑":"统一并发池"],["执行器",executor.value==="replay"?"离线回放":"HTTP Agent"],
      ["模型",model.value||"未选择"],["过程评测",proc+" 个评估器"],["结果评测",out+" 个评估器"],
      ["隔离",executor.value==="replay"?"无需沙箱":"外部执行器负责"]].flatMap(([k,v])=>[el("dt",{},k),el("dd",{},v)]));
    adaptersNote.textContent=executor.value==="http"?(settings.http?"HTTP 执行器已配置；任务隔离与沙箱由外部运行器负责。":"未配置 HTTP Agent，不能启动真实执行。"):"离线回放读取数据集内已有轨迹，不执行 Agent 或外部工具。";
    start.disabled=loading||!chosen.size||!model.value||n>1000||(executor.value==="http"&&!settings.http)||
      !Number.isInteger(repeat.valueAsNumber)||repeat.valueAsNumber<1||repeat.valueAsNumber>50||
      !Number.isInteger(workers.valueAsNumber)||workers.valueAsNumber<1||workers.valueAsNumber>32;
  }
  function redraw(){
    casesNode.replaceChildren(...visible().map(c=>{
      const check=el("input",{type:"checkbox",checked:chosen.has(c.id),onchange:()=>{
        if(check.checked)chosen.add(c.id);else chosen.delete(c.id);updateCount();
      }});
      return el("label",{class:"case"},check,c.name||c.id,tags(c.tags||[]),el("span",{class:"case-id"},c.id));
    }));
    if(!casesNode.hasChildNodes()) casesNode.append(muted("没有匹配用例。"));
    updateCount();
  }
  const start=btn("开始运行",async()=>{
    const job=await api("runs",{suite:suite.value,dataset:dataset.value,executor:executor.value,model:model.value,
      repeats:repeat.valueAsNumber,workers:workers.valueAsNumber,schedule:schedule.value,case_ids:[...chosen]});
    location.hash="report/"+id(job.id);
  },true);
  async function loadCases(fromSuite=false,preset=null){
    const n=++version;loading=true;start.disabled=true;
    try{
      if(fromSuite){
        const c=await api("suites/"+id(suite.value));
        if(n!==version||!isCurrent(stamp))return;
        config=c;dataset.value=preset||c.dataset;
        const d={executor:"replay",model:"demo-balanced",repeats:1,workers:4,schedule:"rounds",...c.run_defaults};
        executor.value=d.executor;model.value=d.model;repeat.value=d.repeats;workers.value=d.workers;schedule.value=d.schedule;
        const proc=c.evaluators.filter(e=>e.phase==="process").length;
        context.textContent="默认数据集："+c.dataset+"   ·   过程 "+proc+" · 结果 "+(c.evaluators.length-proc)+"   ·   "+(c.instruction?"已配置任务指令":"无公共指令");
      }
      if(!dataset.value)throw Error("找不到默认数据集，请选择其他数据集。");
      const d=await api("datasets/"+id(dataset.value));
      if(n!==version||!isCurrent(stamp))return;
      cases=d.cases;chosen=new Set(cases.map(c=>c.id));
      const names=[...new Set(cases.flatMap(c=>Object.keys(c.replay||{})))];
      models.replaceChildren(...names.map(m=>el("option",{value:m})));
      if(executor.value==="replay"&&!names.includes(model.value))model.value=names[0]||"";
      loading=false;redraw();
    }catch(e){if(n===version&&isCurrent(stamp)){cases=[];chosen.clear();loading=false;redraw();message(e.message,true);}}
  }
  suite.addEventListener("change",()=>loadCases(true));dataset.addEventListener("change",()=>loadCases());
  executor.addEventListener("change",()=>{if(executor.value==="http")model.value="";else model.value=models.options[0]?.value||"";updateCount();});
  for(const c of [model,repeat,workers,schedule])c.addEventListener("input",updateCount);
  search.addEventListener("input",redraw);checkAll.addEventListener("change",()=>{for(const c of visible())checkAll.checked?chosen.add(c.id):chosen.delete(c.id);redraw();});
  const step=(n,title)=>el("h2",{},el("span",{class:"step"},n),title);
  const main=el("div",{},card(step("1","目标"),field("评测机",suite),context),
    card(step("2","本次覆盖"),muted("仅影响这次运行，不写回评测机。"),field("数据集",dataset),
      el("div",{class:"fields"},field("执行器",executor),field("模型",model),models,field("重复次数",repeat),field("并发数",workers)),
      field("重复调度",schedule),adaptersNote),
    card(el("div",{class:"toolbar"},step("3","运行范围"),selection),muted("默认全选，可去掉本次不需要执行的用例。"),
      row(el("label",{class:"case"},checkAll,"全选"),el("div",{class:"field grow"},search),
        btn("反选",()=>{visible().forEach(c=>chosen.has(c.id)?chosen.delete(c.id):chosen.add(c.id));redraw();}),
        btn("清空",()=>{chosen.clear();redraw();})),casesNode));
  const right=el("aside",{class:"paper run-summary"},el("h2",{},"本次执行"),summary,el("hr",{}),total,start);
  const hist=card(el("div",{class:"toolbar"},el("h2",{},"运行历史"),el("a",{href:"#history"},"全部记录")),
    history.length?table(["模型","配置","状态","试验数","时间"],history.slice(0,8).map(r=>[el("a",{href:"#report/"+id(r.id)},r.model),r.suite,pill(r.status),String(r.total),new Date(r.created_at).toLocaleString()])):muted("尚无运行记录。"));
  app.replaceChildren(el("h1",{},"触发评测"),el("div",{class:"run-layout"},main,right),hist);
  await loadCases(true,params.get("dataset"));
}
function stats(s) {
  return el("div",{class:"stats"},[["进度",s.completed+" / "+s.total],["通过率（已评分）",pct(s.pass_rate)],
    ["平均分",num(s.average)],["P95 耗时（ms）",num(s.p95_ms)],["平均 Token",num(s.average_tokens)],
    ["待人工 / 错误",s.pending+" / "+s.error]].map(([k,v])=>el("div",{class:"stat"},mutedInline(k),el("b",{},v))));
}
async function history(params, stamp) {
  const [records,datasets]=await Promise.all([api("runs"),api("datasets")]);
  if(!isCurrent(stamp)) return;
  const filter=select([["","全部数据集"],...datasets.map(x=>[x.id,x.name])],params.get("dataset")||"");
  const results=el("div");
  const listings=el("div");
  function redraw() {
    results.replaceChildren();
    const picks=new Set();
    const rows=records.filter(r=>!filter.value||r.dataset===filter.value).map(r=>{
      const ck=el("input",{type:"checkbox","aria-label":"选择 "+r.model+" "+r.id,
        disabled:r.status!=="complete",onchange:()=>{if(ck.checked)picks.add(r.id);else picks.delete(r.id);}});
      return [ck,el("a",{href:"#report/"+id(r.id)},r.model),r.dataset,r.suite,pill(r.status),String(r.total),
        new Date(r.created_at).toLocaleString()];
    });
    listings.replaceChildren(table(["选择","模型 / 报告","数据集","配置","状态","试验数","时间"],rows),
      ...(rows.length?[]:[muted("还没有匹配的运行。")]),
      btn("对比所选模型运行",async()=>{
        if(!filter.value) throw Error("请先选择一个数据集。");
        const reports=await api("compare",{dataset:filter.value,ids:[...picks]});
        const names=[...new Set(reports.flatMap(r=>Object.keys(r.summary.metrics)))];
        results.replaceChildren(card(el("h2",{},"同批口径对比"),
          table(["模型","通过率","平均分","P95 ms","平均 Token","待人工","错误",...names],reports.map(r=>{
            const s=r.summary;
            return [el("a",{href:"#report/"+id(r.id)},r.options.model),pct(s.pass_rate),num(s.average),
              num(s.p95_ms),num(s.average_tokens),String(s.pending),String(s.error),
              ...names.map(n=>s.metrics[n]?num(s.metrics[n].average)+" (n="+s.metrics[n].n+")":"—")];
          }))));
      },true));
  }
  filter.addEventListener("change",redraw);
  app.replaceChildren(el("h1",{},"运行历史"),muted("对比要求同一数据集版本、配置、运行范围、重复次数和执行器。"),
    card(field("数据集筛选",filter),listings),results);
  redraw();
}
function renderTrial(t,run,stamp) {
  const expanded = el("div");
  const det=el("details",{},el("summary",{},t.case_id+" · 第 "+t.repetition+" 轮 · ",pill(t.status),"　"+num(t.score)),expanded);
  det.addEventListener("toggle", async ()=>{
    if(!det.open || expanded.hasChildNodes()) return;
    expanded.append(muted("读取详情…"));
    try {
      const full=await api("runs/"+id(run)+"/trial/"+id(t.case_id)+"/"+t.repetition);
      if(!isCurrent(stamp)) return;
      expanded.replaceChildren(...(full.execution_error?[el("p",{},full.execution_error)]:[]),
        table(["评估器","阶段","状态","得分","阈值","依据"],full.grades.map(g=>[g.id,phases[g.phase],pill(g.status),num(g.score),num(g.threshold),g.reason])),
        ...full.grades.filter(g=>g.type==="manual").map(g=>{
          const score=input(g.score??"",{type:"number",min:0,max:1,step:"any"}), note=input(g.reason==="Waiting for manual review"?"":g.reason);
          return el("div",{class:"fields"},field(g.id+" 人工评分",score),field("备注",note),
            btn("提交人工评分",async()=>{
              await api("runs/"+id(run)+"/review",{case:t.case_id,repetition:t.repetition,evaluator:g.id,score:score.valueAsNumber,note:note.value});
              await route();
              message("人工评分已保存");
            }));
        }),
        ...[["执行轨迹与资源消耗",full.process],["结果、产物和 diff",full.outcome ? {...full.outcome,screenshots:Object.keys(full.outcome.screenshots||{})} : null]].filter(x=>x[1]).map(([label,data])=>
          el("details",{},el("summary",{},label),el("pre",{},pretty(data)))),
        ...Object.entries(full.outcome?.diff||{}).map(([name,value])=>el("details",{},el("summary",{},"文件 Diff · "+name),
          el("pre",{class:"diff-view"},String(value).split("\n").map(line=>el("span",{class:line.startsWith("+")&&!line.startsWith("+++")?"diff-add":line.startsWith("-")&&!line.startsWith("---")?"diff-del":"diff-context"},line+"\n"))))),
        ...Object.entries(full.outcome?.screenshots||{}).map(([name,data])=>el("details",{},
          el("summary",{},"截图 · "+name),el("img",{alt:name,src:"data:image/png;base64,"+data,loading:"lazy",class:"screenshot"}))));
    } catch(e) {expanded.replaceChildren(el("p",{},e.message));}
  });
  return det;
}
async function report(run,stamp) {
  const r=await api("runs/"+id(run));
  if(!isCurrent(stamp)) return;
  const existing=document.querySelector("#live-report");
  const filter=select([["","所有状态"],["pass","通过"],["fail","未通过"],["error","错误"],["pending","待人工"]]);filter.setAttribute("aria-label","试验状态");
  const query=input("",{type:"search",placeholder:"搜索用例 ID","aria-label":"搜索用例 ID"});
  const trialList=el("div");
  function shown(){
    const filtered=r.trials.filter(t=>(!filter.value||t.status===filter.value)&&t.case_id.toLowerCase().includes(query.value.toLowerCase().trim()));
    trialList.replaceChildren(...filtered.map(t=>renderTrial(t,run,stamp)),...(filtered.length?[]:[muted("没有匹配试验。")]));
  }
  filter.addEventListener("change",shown);query.addEventListener("input",shown);shown();
  const content=[el("div",{class:"toolbar"},row(el("a",{href:"#history?dataset="+id(r.dataset.id)},"返回历史"),pill(r.status)),
      btn("导出报告摘要",()=>downloadJson("run-"+r.id+".json",r))),
    el("h1",{},r.suite.name),muted(r.dataset.name+" · "+r.options.model+" · "+r.options.executor+" · "+r.id.slice(0,8)),
    card(el("h2",{},"结果概览"),el("progress",{class:"report-progress",max:r.summary.total||1,value:r.summary.completed}),
      stats(r.summary),r.error?el("p",{},r.error):null,
      table(["指标","平均分","已出分数"],Object.entries(r.summary.metrics).map(([k,v])=>[k,num(v.average),String(v.n)]))),
    card(el("div",{class:"toolbar"},el("h2",{},"试验明细（"+r.trials.length+"）"),row(filter,query)),trialList)];
  if(existing && r.status==="running" && existing.dataset.count===String(r.summary.completed)) {
    timer=setTimeout(()=>report(run,stamp).catch(e=>message(e.message,true)),1000);return;
  }
  if(r.status==="running") timer=setTimeout(()=>report(run,stamp).catch(e=>message(e.message,true)),1000);
  app.replaceChildren(el("div",{id:"live-report","data-count":r.summary.completed},content));
}
async function route() {
  const stamp=++generation;clearTimeout(timer);message();app.replaceChildren(muted("加载中…"));
  const [path,query]=location.hash.slice(1).split("?");
  const [view,item]=(path||"datasets").split("/");
  const params=new URLSearchParams(query);
  document.querySelector("#page-title").textContent=({datasets:"数据集",suites:"评测配置",run:"发起评测",report:"运行报告",history:"运行历史"})[view]||"运行历史";
  document.querySelectorAll("nav a").forEach(a=>{
    if(a.hash==="#"+(view==="report"?"history":view)) a.setAttribute("aria-current","page");else a.removeAttribute("aria-current");
  });
  try {
    if(view==="datasets") await datasetsPage(item,stamp);
    else if(view==="suites") await documents(view,item,stamp);
    else if(view==="run") await runPage(params,stamp);
    else if(view==="report"&&item) await report(item,stamp);
    else await history(params,stamp);
  } catch(e) {if(isCurrent(stamp)) {app.replaceChildren();message(e.message,true);}}
}
window.addEventListener("hashchange",route);
route();
