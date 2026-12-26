import { createServer } from "node:http";

export const TEST_PAGE = `<!doctype html><title>Oshawott test page</title>
<style>body{font:15px/1.5 system-ui;margin:40px}input,button{font:inherit;padding:4px 8px}</style>
<h1>Hello</h1><p>A page for the extension's tests: a search box and a button.</p>
<input id="q" placeholder="Search"><button id="go" onclick="out.textContent='searched: '+q.value">Go</button>
<p id="out">nothing yet</p>`;

export const ACTIONS_PAGE = `<!doctype html><title>Actions fixture</title>
<label for="size">Size</label><select id="size" onchange="log('select:'+this.value)"><option value="s">Small</option><option value="m">Medium</option><option value="l" disabled>Large</option></select>
<form onsubmit="event.preventDefault();log('submit:'+this.q.value)"><input name="q" aria-label="Query"><input type="submit" value="Search"></form>
<a href="#pic"><img alt="Picture link" width="16" height="16" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="></a>
<label><input type="checkbox" id="agree" checked> Agree</label>
<button id="menu" aria-expanded="false" onpointerdown="this.setAttribute('aria-expanded','true');log('pointerdown')" onmousedown="log('mousedown')" onclick="log('click')">Menu</button>
<button id="off" disabled>Off</button>
<button id="break" onclick="Promise.reject(new Error('nope'));null.boom">Break</button>
<div id="hover" role="button" tabindex="0" onmouseover="log('hover')">Hover me</div>
<div id="rich" contenteditable="true" aria-label="Rich">old</div>
<button id="later" onclick="setTimeout(()=>{const p=document.createElement('p');p.id='late';p.textContent='Arrived';document.body.append(p)},300)">Later</button>
<input id="keys" aria-label="Keys" onkeydown="log('key:'+event.key+':'+event.code+(event.shiftKey?'+shift':''))">
<input id="secret" type="password" aria-label="Secret" value="hunter2">
<pre id="log"></pre><script>function log(t){document.getElementById('log').textContent+=t+' '}</script>`;

export const INSPECT_PAGE = `<!doctype html><title>Inspect fixture</title>
<section id="scope"><h2>Inside region</h2><button id="inside">Inside</button>
<table id="in-table"><tr><th>Key</th></tr><tr><td>scoped-cell</td></tr></table></section>
<section id="outside"><p>Outside region</p><button>Outside</button></section>
<table id="scores"><caption>Scores</caption><thead><tr><th>Name</th><th>Score</th></tr></thead>
<tbody><tr style="display:none"><td>hidden row</td><td>-1</td></tr>${Array.from({ length: 60 }, (_, i) => `<tr><td>row ${i}</td><td>${i}</td></tr>`).join("")}</tbody></table>
<div role="grid" id="aria"><div role="row"><span role="columnheader">Col</span></div><div role="row"><span role="gridcell">aria-cell</span></div></div>
<ul id="fruits"><li>Apple<ul><li>Green</li></ul></li><li hidden>Hidden fruit</li><li>Pear</li></ul>
<dl id="terms"><div><dt>Term</dt><dd>Definition</dd></div><div style="display:none"><dt>Hidden term</dt><dd>Hidden definition</dd></div><dt>Other</dt><dd>Second</dd></dl>
${Array.from({ length: 30 }, (_, i) => `<i class="many">${i}</i>`).join("")}
<div id="long" data-long="${"v".repeat(800)}">${"long text ".repeat(100)}</div>
<form id="login"><input id="pw" type="PassWord" value="hunter2"><template><div><template><input type="password" value="nested-secret"></template></div><input type="password" value="template-secret"></template></form>
<div id="named"></div><script>document.getElementById("named").setAttribute("x".repeat(5000), "1")</script>
<button id="add" onclick="document.body.insertAdjacentHTML('beforeend','<div id=dyn data-x=made style=width:120px;height:30px;color:rgb(1,2,3)>made</div>')">Add</button>
<button id="count" onclick="n.textContent=Number(n.textContent)+1">Count</button><output id="n">0</output>
<button id="spa" onclick="history.pushState({},'','/inspect?spa=1');this.textContent='Routed'">Route</button>
<button id="bounce" onclick="const back=location.pathname+location.search;history.pushState({},'','/inspect?away=1');history.pushState({},'',back)">Bounce</button>
<button id="hash" onclick="location.hash='part'">Hash</button>`;

export const NESTED_PAGE = `<!doctype html><title>Nested fixture</title>
<div id="open-host"></div><div id="closed-host"></div><div id="hidden-host" hidden></div>
<div id="boxless-host" style="display:contents"></div>
<iframe src="/nested-frame" style="display:block;width:420px;height:180px;border:6px solid #888"></iframe>
<button id="reveal" aria-expanded="false">Reveal</button>
<input id="fu" type="file" multiple aria-label="Attach" onchange="log('files:'+[...this.files].map(f=>f.name+':'+f.size).join(','))">
<div id="ctx" role="button" tabindex="0" onclick="log('ctx:click')" oncontextmenu="event.preventDefault();log('ctx:menu')">Context</div>
<div id="dbl" role="button" tabindex="0" onclick="log('dbl:click')" ondblclick="log('dbl:dblclick')">Dbl</div>
<pre id="log"></pre><script>
function log(t){document.getElementById('log').textContent+=t+' '}
const open=document.getElementById('open-host').attachShadow({mode:'open'});
open.innerHTML='<style>p { --shadow-source: private-css }</style><p>Shadowed words</p><p hidden>Hidden shadow child</p><button id="sh-open">Shadow Open</button>';
open.querySelector('#sh-open').addEventListener('click',()=>log('shadow:open'));
const closed=document.getElementById('closed-host').attachShadow({mode:'closed'});
closed.innerHTML='<p>Sealed words</p><button id="sh-closed">Shadow Closed</button>';
closed.querySelector('#sh-closed').addEventListener('click',()=>log('shadow:closed'));
document.getElementById('hidden-host').attachShadow({mode:'open'}).innerHTML='<p>Hidden shadow host</p>';
document.getElementById('boxless-host').attachShadow({mode:'open'}).innerHTML='<p>Boxless host words</p><div style="display:contents">Boxless child words<span hidden>Hidden boxless child</span></div>';
document.getElementById('reveal').addEventListener('click',function(){
this.setAttribute('aria-expanded','true');log('reveal');
const m=document.createElement('div');m.setAttribute('role','menu');
m.innerHTML='<button role="menuitem">Item A</button><button role="menuitem">Item B</button>';
document.body.append(m)});
</script>`;

export const NESTED_FRAME = `<!doctype html><title>Inner frame</title>
<p>Frame words</p>
<input id="ff" aria-label="Frame field">
<button id="fb" onclick="document.getElementById('flog').textContent='frame-clicked'">Frame button</button>
<p id="flog"></p>`;

export const EXTRACT_PAGE = `<!doctype html><title>Extract fixture</title>
<ul id="results">
<li class="card"><a href="/item/1"><h3>Otter plush</h3></a><span class="price">$12</span><img src="img/1.png" alt=""></li>
<li class="card" style="display:none"><a href="/item/hidden"><h3>Hidden</h3></a></li>
<li class="card"><a href="/item/2?by=a@b"><h3>River
  stone</h3></a><input class="qty" value="1" aria-label="Quantity"></li>
</ul>
<section><div class="card"><h3>Elsewhere</h3></div></section>
<script>document.querySelector(".qty").value = "3"</script>`;

export const FEED_PAGE = `<!doctype html><title>Feed fixture</title><div id="feed" style="height:400px;overflow:auto"><div id="rows" style="position:relative"></div></div>
<script>
let loaded = 15, loading = false;
function draw() {
	rows.style.height = loaded * 40 + "px";
	const first = Math.floor(feed.scrollTop / 40), count = Math.min(12, loaded - first);
	while (rows.children.length < count) rows.append(Object.assign(document.createElement("a"), { className: "row" }));
	while (rows.children.length > count) rows.lastChild.remove();
	[...rows.children].forEach((row, i) => { row.href = "/post/" + (first + i); row.textContent = "Seen " + Math.round(performance.now()); row.style.cssText = "position:absolute;height:40px;top:" + (first + i) * 40 + "px"; });
	if (first + count >= loaded && loaded < 45 && !loading) { loading = true; setTimeout(() => { loaded += 15; loading = false; draw(); }, 700); }
}
feed.onscroll = draw; draw();
</script>`;

export const NATIVE_PAGE = `<!doctype html><title>Native fixture</title>
<style>body{margin:20px}.zone{width:160px;height:60px;border:2px dashed #888;margin:8px;display:inline-block}</style>
<button id="trusted" onclick="log('click:'+event.isTrusted)">Trusted</button>
<input id="field" aria-label="Field" oninput="log('input:'+event.isTrusted)" onkeydown="if(event.key==='Enter')log('enter:'+event.isTrusted+':'+this.value)">
<button id="ask" onclick="log('confirm:'+confirm('Delete it?'))">Ask</button>
<button id="guard" onclick="onbeforeunload=(e)=>{e.preventDefault();e.returnValue=''}">Guard</button>
<button id="save" onclick="fetch('/api/save',{method:'POST'}).then(r=>log('saved:'+r.status))">Save</button>
<a href="/items.json" download="exported.json">Export</a>
<div id="card" class="zone" draggable="true" tabindex="0" aria-label="Card" ondragstart="event.dataTransfer.setData('text/plain','card')">Card</div>
<div id="drop" class="zone" tabindex="0" aria-label="Drop zone" ondragover="event.preventDefault()" ondrop="event.preventDefault();log('drop:'+event.dataTransfer.getData('text/plain'))">Drop here</div>
<a href="/extract" target="_blank">Popup</a>
<iframe title="Payment" src="FRAME_ORIGIN/native-frame" style="display:block;width:320px;height:40px;border:1px solid #888"></iframe>
<pre id="log"></pre><script>function log(t){document.getElementById('log').textContent+=t+' '}</script>`;

export const FRAMED_PAGE = `<!doctype html><title>Framed fixture</title><p style="margin-bottom:1500px">Above</p>
<iframe title="Checkout" src="FRAME_ORIGIN/framed-inner" style="display:block;width:320px;height:120px;border:5px solid #888;padding:7px"></iframe>
<p id="paid">Not paid</p><script>onmessage=(event)=>{paid.textContent='Paid by a '+event.data+' press'}</script>`;
const FRAMED_INNER = `<!doctype html><p style="margin-bottom:400px">Checkout words</p>
<button onclick="this.replaceWith('Thank you');parent.postMessage(event.isTrusted?'trusted':'scripted','*')">Pay now</button>`;

export const SCROLL_PAGE = `<!doctype html><title>Scroll fixture</title>
<style>body{margin:0}#pane{height:120px;overflow:auto;border:1px solid #888}#pane p{height:30px;margin:0}</style>
<div id="pane" aria-label="Messages" onwheel="log('wheel:'+event.isTrusted)">${Array.from({ length: 30 }, (_, i) => `<p>Message ${i}</p>`).join("")}</div>
<div style="height:3000px">Long page</div>
<pre id="log"></pre><script>function log(t){document.getElementById('log').textContent+=t+' '}</script>`;

export const DRAWN_PAGE = `<!doctype html><title>Drawn fixture</title><p id="feed">Loading</p>
<script>new IntersectionObserver(([seen])=>{if(seen.isIntersecting)requestAnimationFrame(()=>{feed.textContent='Drawn in a frame'})}).observe(feed)</script>`;

const CJK_TEXT = "BT /F1 12 Tf 20 100 Td <4E2D65876587672C> Tj ET";
/** Its font has no Unicode map of its own, as in many Chinese PDFs: the text comes out only with the predefined character maps. */
export const CJK_PDF = `%PDF-1.4
1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj
2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj
3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj
4 0 obj\n<< /Length ${CJK_TEXT.length} >>\nstream\n${CJK_TEXT}\nendstream\nendobj
5 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>\nendobj
6 0 obj\n<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor 7 0 R >>\nendobj
7 0 obj\n<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>\nendobj
trailer\n<< /Size 8 /Root 1 0 R >>\n%%EOF`;

export const TEST_DOWNLOAD = `${JSON.stringify({ items: [1, 2, 3], note: "Oshawott 文件" })}\n`;
export const TEST_LARGE_DOWNLOAD = JSON.stringify({ padding: "x".repeat(1_100_000), ending: "complete" });

export function modelApi() {
	const requests = [];
	const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };
	const authorized = (req) => req.headers.authorization === "Bearer local-key";
	return { requests, routes: {
		"OPTIONS /v1/models": (_req, res) => res.writeHead(204, cors).end(),
		"OPTIONS /v1/chat/completions": (_req, res) => res.writeHead(204, cors).end(),
		"GET /v1/models": (req, res) => {
			if (!authorized(req)) return res.writeHead(401, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ error: { message: "unauthorized" } }));
			res.writeHead(200, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [
				{ id: "local-reasoning", object: "model", reasoning: true, input: ["text", "image"], context_length: 65536, max_output_tokens: 8192 },
				{ id: "local-unused", object: "model", context_length: 32768, max_output_tokens: 4096 },
			] }));
		},
		"POST /v1/chat/completions": (req, res) => {
			if (!authorized(req)) return res.writeHead(401, cors).end();
			let body = "";
			req.on("data", (chunk) => { body += chunk; });
			req.on("end", () => {
				const parsed = JSON.parse(body);
				requests.push(parsed);
				const model = parsed.model ?? "unknown";
				const reasoning = parsed.reasoning_effort ?? "off";
				const chunk = (delta, finishReason = null) => `data: ${JSON.stringify({
					id: "chatcmpl-oshawott", object: "chat.completion.chunk", created: 1_700_000_000, model,
					choices: [{ index: 0, delta, finish_reason: finishReason }],
				})}\n\n`;
				const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
				res.writeHead(200, { ...cors, "content-type": "text/event-stream", "cache-control": "no-cache" }).end(
					chunk({ role: "assistant", content: `Local answer: model=${model} reasoning=${reasoning}` })
					+ chunk({}, "stop")
					+ `data: ${JSON.stringify({ id: "chatcmpl-oshawott", object: "chat.completion.chunk", created: 1_700_000_000, model, choices: [], usage })}\n\n`
					+ "data: [DONE]\n\n",
				);
			});
		},
	} };
}

export async function testSite({ page = TEST_PAGE, routes = {} } = {}) {
	const redirects = { get302: 0, post307: 0, target: 0 };
	const markdownImage = { count: 0, referer: "" };
	const server = createServer((req, res) => {
		const route = routes[`${req.method} ${req.url}`];
		if (route) return route(req, res);
		if (req.url === "/markdown-image.png") {
			markdownImage.count++;
			markdownImage.referer = req.headers.referer ?? "";
			return res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jIakAAAAASUVORK5CYII=", "base64"));
		}
		if (req.url === "/markdown-image-hits") return res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" }).end(JSON.stringify(markdownImage));
		if (req.url === "/signed-in") return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "login=ann; HttpOnly; SameSite=Strict" }).end("<!doctype html><title>Signed in</title><script>window.fetch = () => Promise.reject(new Error('the page\'s own fetch'))</script>");
		if (req.url === "/api/me") return res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ method: req.method, cookie: req.headers.cookie ?? "", origin: req.headers.origin ?? "" }));
		if (req.url === "/api/bytes") return res.writeHead(200, { "content-type": "application/octet-stream" }).end(Buffer.from(Array.from({ length: 256 }, (_, byte) => byte)));
		if (req.url === "/leave-302") return res.writeHead(302, { location: `http://localhost:${server.address().port}/redirect-target` }).end();
		if (req.url === "/report.pdf") return res.writeHead(200, { "content-type": "application/pdf" }).end(CJK_PDF);
		if (req.url === "/actions") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(ACTIONS_PAGE);
		if (req.url === "/nested") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(NESTED_PAGE);
		if (req.url === "/nested-frame") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(NESTED_FRAME);
		if (req.url === "/extract") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(EXTRACT_PAGE);
		if (req.url === "/feed") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(FEED_PAGE);
		if (req.url === "/drawn") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(DRAWN_PAGE);
		if (req.url === "/scroll") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(SCROLL_PAGE);
		if (req.url === "/native") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(NATIVE_PAGE.replace("FRAME_ORIGIN", `http://localhost:${req.socket.localPort}`));
		if (req.url === "/framed") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(FRAMED_PAGE.replace("FRAME_ORIGIN", `http://localhost:${req.socket.localPort}`));
		if (req.url === "/framed-inner") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(FRAMED_INNER);
		if (req.url === "/native-frame") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end('<!doctype html><body style="margin:0"><input id="card" aria-label="Card number" value="old" style="width:100%;height:100%;box-sizing:border-box">');
		if (req.method === "POST" && req.url === "/api/save") return res.writeHead(500, { "content-type": "application/json" }).end("{}");
		if (req.url?.startsWith("/inspect")) {
			const strict = req.url === "/inspect-csp" ? { "content-security-policy": "default-src 'none'; script-src 'none'" } : {};
			return res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...strict }).end(INSPECT_PAGE);
		}
		if (req.method === "GET" && (req.url === "/items.json" || req.url === "/large.json")) {
			return res.writeHead(200, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" }).end(req.url === "/items.json" ? TEST_DOWNLOAD : TEST_LARGE_DOWNLOAD);
		}
		if (req.url === "/redirect-302" || req.url === "/redirect-307") {
			if (req.method === "GET" && req.url === "/redirect-302") redirects.get302++;
			if (req.method === "POST" && req.url === "/redirect-307") redirects.post307++;
			return res.writeHead(req.url.endsWith("302") ? 302 : 307, { location: `http://127.0.0.1:${server.address().port}/redirect-target`, "access-control-allow-origin": "*" }).end();
		}
		if (req.url === "/redirect-target") {
			redirects.target++;
			return res.writeHead(200, { "access-control-allow-origin": "*" }).end("must not be requested");
		}
		if (req.url?.startsWith("/redirect-")) return res.writeHead(404, { "access-control-allow-origin": "*" }).end();
		res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { url: `http://127.0.0.1:${server.address().port}/`, redirectHits: () => ({ ...redirects }), close: () => server.close() };
}
