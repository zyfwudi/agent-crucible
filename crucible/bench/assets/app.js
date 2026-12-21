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
async function documents(kind, selected, stamp) {
  const dataset = kind === "datasets", title = dataset?"数据集":"评测配置";
  const [list, collections] = await Promise.all([api(kind), dataset?Promise.resolve([]):api("datasets")]);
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
          const rules = text(ev.ruleDraft ?? pretty(ev.rules || [{field:ev.phase==="process"?"steps":"answer",op:"exists"}]),"json");
          add("评分规则 JSON（field、op、value 或 expected）",rules,()=>{ev.ruleDraft=rules.value;});
        }
        if (typ==="llm-judge") {
          const p = text(ev.prompt || ""), m = input(ev.model || "default");
          add("裁判 Prompt",p,()=>{ev.prompt=p.value;});
          add("裁判模型",m,()=>{ev.model=m.value;});
        }
        if (typ==="script") {
          const plug = input(ev.plugin || "");
          add("本地插件 ID",plug,()=>{ev.plugin=plug.value;});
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
      return [ev.phase, card(el("div",{class:"fields"},field("名称 / ID",eid),field("类型",type),
        field("阶段",phase),field("通过阈值",threshold),field("权重",weight)),extra,btn("删除评估器",()=>{
          evaluators.splice(index,1);configCards();
        }))];
    });
    read=()=>({...item,id:slug.value,name:name.value,dataset:ds.value,instruction:description.value,evaluators:evaluators.map(ev=>{
      const {ruleDraft,...out}=ev;
      if (["assert","rubric"].includes(ev.type)) out.rules=ruleDraft!=null?JSON.parse(ruleDraft):ev.rules || [{field:ev.phase==="process"?"steps":"answer",op:"exists"}];
      return out;
    })});
    editPane.replaceChildren(card(el("h2",{},"基础"),el("div",{class:"fields"},field("配置 ID",slug),field("评测名称",name),field("默认数据集",ds)),field("公共任务指令",description)),
      ...Object.entries(phases).map(([key,title])=>el("section",{},el("h2",{},title),
        muted(key==="process"?"工具调用、步骤、Token 和耗时。":"答案、文件内容和 diff；不把执行轨迹交给结果裁判。"),
        boxes.filter(x=>x[0]===key).map(x=>x[1]), card(btn("添加"+title+"器",()=>{
          let idx=evaluators.length+1;
          while(evaluators.some(ev=>ev.id==="check-"+idx)) idx++;
          evaluators.push({id:"check-"+idx,type:"assert",phase:key,threshold:1});
          configCards();
        })))));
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
  const content = el("div",{},el("h1",{},title),muteScope(dataset),editPane,
    card(row(!dataset ? btn("切换：表单 / JSON",()=>{const next=read();
        if (!Array.isArray(next.evaluators)) throw Error("评估器必须是列表");
        if (picked!=="~new" && next.id!==picked) throw Error("不能在编辑模式修改已有配置 ID");
        item=next;slug.value=item.id;name.value=item.name;ds.value=item.dataset;
        description.value=item.instruction||"";evaluators=structuredClone(item.evaluators);
        mode=mode==="cards"?"json":"cards";present();}) : null,
      btn("保存"+title,async()=>{
        const data=read();
        if(picked!=="~new" && data.id!==picked) throw Error("不能在编辑模式修改已有配置 ID");
        const saved=await api(kind,data);
        if (saved.id!==picked) location.hash=kind+"/"+id(saved.id);
        else message(title+"已保存");
      },true), !dataset && picked!=="~new" ? el("a",{href:"#run?suite="+id(picked)},"运行此配置") : null)));
  const side=el("aside",{class:"paper sidebar","aria-label":title},
    btn("＋ 新建"+title,()=>{location.hash=kind+"/~new";},true),
    list.map(r=>el("button",{type:"button","aria-pressed":String(picked===r.id),onclick:()=>{location.hash=kind+"/"+id(r.id);}},r.name)));
  app.replaceChildren(el("div",{class:"layout"},side,content));
  present();
}
function mutedInline(s) { return el("small",{},s); }
function muteScope(dataset) { return muted(dataset?"维护任务和预期，预期不会发送给执行 Agent。":"配置两阶段评测。同一份配置可从 CLI 或 Web 发起运行。"); }
async function runPage(params, stamp) {
  const [suites,datasets,settings] = await Promise.all([api("suites"),api("datasets"),api("settings")]);
  if (!isCurrent(stamp)) return;
  if (!suites.length || !datasets.length) throw Error("先创建数据集与评测配置。");
  const suite=select(suites.map(x=>[x.id,x.name]),params.get("suite")||suites[0].id);
  const dataset=select(datasets.map(x=>[x.id,x.name]));
  const executor=select([["replay","离线回放"],...(settings.http?[["http","HTTP Agent"]]:[])]);
  const model=input("demo-balanced",{list:"models"});
  const models=el("datalist",{id:"models"});
  const repeat=input(1,{type:"number",min:1,max:50,step:1});
  const workers=input(4,{type:"number",min:1,max:32,step:1});
  const schedule=select([["rounds","逐轮执行"],["pool","统一并发池"]]);
  const search=input("",{type:"search",placeholder:"搜索名称 / ID / 标签"});
  const casesNode=el("div",{class:"checks"});
  const selection=el("b");
  let cases=[], chosen=new Set(), version=0;
  function updateCount() {
    selection.textContent=chosen.size+" / "+cases.length+" 个用例 · "+(chosen.size*(repeat.valueAsNumber||0))+" 次试验";
  }
  function visible() {
    const q=search.value.trim().toLowerCase();
    return cases.filter(c=>[c.id,c.name,...(c.tags||[])].join(" ").toLowerCase().includes(q));
  }
  function redraw() {
    casesNode.replaceChildren(...visible().map(c=>{
      const check=el("input",{type:"checkbox",checked:chosen.has(c.id),onchange:()=>{
        if(check.checked) chosen.add(c.id); else chosen.delete(c.id);updateCount();
      }});
      return el("label",{class:"case"},check,c.name||c.id,mutedInline(" · "+c.id+" "+(c.tags||[]).join(" / ")));
    }));
    updateCount();
  }
  const start = btn("开始运行",async()=>{
    const job=await api("runs",{suite:suite.value,dataset:dataset.value,executor:executor.value,model:model.value,
      repeats:repeat.valueAsNumber,workers:workers.valueAsNumber,schedule:schedule.value,case_ids:[...chosen]});
    location.hash="report/"+id(job.id);
  },true);
  async function loadCases(fromSuite=false,preset=null) {
    const n=++version;
    start.disabled=true;
    try {
      if(fromSuite) {
        const c=await api("suites/"+id(suite.value));
        if(n!==version||!isCurrent(stamp)) return;
        dataset.value=preset || c.dataset;
      }
      if(!dataset.value) throw Error("找不到默认数据集，请选择其他数据集。");
      const d=await api("datasets/"+id(dataset.value));
      if(n!==version||!isCurrent(stamp)) return;
      cases=d.cases;
      chosen=new Set(cases.map(c=>c.id));
      const names=[...new Set(cases.flatMap(c=>Object.keys(c.replay||{})))];
      models.replaceChildren(...names.map(m=>el("option",{value:m})));
      if(executor.value==="replay" && !names.includes(model.value)) model.value=names[0] || "";
      start.disabled=false;redraw();
    } catch(e) {if(n===version&&isCurrent(stamp)) {cases=[];chosen.clear();redraw();message(e.message,true);}}
  }
  suite.addEventListener("change",()=>loadCases(true));
  dataset.addEventListener("change",()=>loadCases());
  executor.addEventListener("change",()=>{if(executor.value==="http") model.value=""; else model.value=models.options[0]?.value||"";});
  search.addEventListener("input",redraw);repeat.addEventListener("input",updateCount);
  app.replaceChildren(el("h1",{},"发起评测"),muted("运行参数只影响本次执行，不覆盖已保存的配置。"),
    card(el("h2",{},"评测目标"),el("div",{class:"fields"},field("评测配置",suite),field("数据集",dataset),
      field("执行器",executor),field("模型",model),models),
      muted(settings.http?"HTTP 执行器由启动 Web 的操作者配置。":"当前只启用离线回放；配置 HTTP Agent 后可测真实运行。")),
    card(el("h2",{},"重复与并发"),el("div",{class:"fields"},field("重复次数",repeat),field("并发数",workers),field("调度",schedule))),
    card(el("h2",{},"运行范围"),field("筛选用例",search),casesNode,row(
      btn("选中筛选结果",()=>{visible().forEach(c=>chosen.add(c.id));redraw();}),
      btn("清空",()=>{chosen.clear();redraw();}))),
    card(row(selection,start)));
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
  const content=[row(pill(r.status),el("a",{href:"#history?dataset="+id(r.dataset.id)},"返回历史")),
    el("h1",{},r.suite.name),muted(r.dataset.name+" · "+r.options.model+" · "+r.options.executor+" · "+r.id.slice(0,8)),
    card(el("h2",{},"结果概览"),stats(r.summary),r.error?el("p",{},r.error):null,
      table(["指标","平均分","已出分数"],Object.entries(r.summary.metrics).map(([k,v])=>[k,num(v.average),String(v.n)]))),
    card(el("h2",{},"试验明细"),r.trials.map(t=>renderTrial(t,run,stamp)))];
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
  document.querySelectorAll("nav a").forEach(a=>{
    if(a.hash==="#"+(view==="report"?"history":view)) a.setAttribute("aria-current","page");else a.removeAttribute("aria-current");
  });
  try {
    if(view==="datasets"||view==="suites") await documents(view,item,stamp);
    else if(view==="run") await runPage(params,stamp);
    else if(view==="report"&&item) await report(item,stamp);
    else await history(params,stamp);
  } catch(e) {if(isCurrent(stamp)) {app.replaceChildren();message(e.message,true);}}
}
window.addEventListener("hashchange",route);
route();
