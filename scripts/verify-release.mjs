import { readFile,writeFile,mkdir,mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { extensionName,sourceName,version,validateRuntime,audit,writeTree } from "./release-files.mjs";
const archive=process.argv[2]??`release/${extensionName}`;
const bytes=new Uint8Array(await readFile(archive)),runtime=unzipSync(bytes);
validateRuntime(runtime);
const source=unzipSync(runtime[`compliance/${sourceName}`]);audit(source);
await mkdir("test-results",{recursive:true});
const root=await mkdtemp(resolve("test-results/packaged-extension-"));await writeTree(root,runtime);
if(!process.env.PLAYWRIGHT_BROWSERS_PATH&&existsSync(".playwright"))process.env.PLAYWRIGHT_BROWSERS_PATH=resolve(".playwright");
const {chromium,expect}=await import("@playwright/test");
const context=await chromium.launchPersistentContext(await mkdtemp(resolve("test-results/package-profile-")),{
 channel:"chromium",headless:true,viewport:{width:1280,height:900},
 args:[`--disable-extensions-except=${root}`,`--load-extension=${root}`, "--lang=en-US"]
});
const errors=[],badRequests=[],checks=[];
context.on("page",page=>{
 page.on("pageerror",error=>errors.push(error.message));
 // A request the browser cancels itself (net::ERR_ABORTED) is not a missing resource: the settings preview creates in-player frames, and
// unmounting them while a frame request is still in flight cancels it. Missing files fail as 404/ERR_FILE_NOT_FOUND and still count.
 page.on("requestfailed",request=>{if(request.failure()?.errorText!=="net::ERR_ABORTED")badRequests.push(new URL(request.url()).pathname);});
 page.on("response",response=>{if(response.status()>=400)badRequests.push(new URL(response.url()).pathname);});
 page.on("request",request=>{if(/^https?:/.test(request.url()))errors.push("Unexpected external network request");});
});
try{
const worker=context.serviceWorkers()[0]??await context.waitForEvent("serviceworker"),id=new URL(worker.url()).host;
const granted=await worker.evaluate(()=>chrome.permissions.getAll());
assert.deepEqual((granted.origins??[]).filter(origin=>/^https?:/.test(origin)),[]);
checks.push("No website permission granted on installation");
const options=await context.newPage();await options.goto(`chrome-extension://${id}/options.html`);
await expect(options.getByRole("heading",{name:"Enhancement",exact:true})).toBeVisible();
// The live preview creates in-player frames; switching sections unmounts it, which aborts any frame request still in flight.
await options.waitForLoadState("networkidle");
for(const name of ["Controls","Compare","HUD"])await expect(options.getByRole("switch",{name,exact:true})).not.toBeChecked();
checks.push("Hidden player-tool defaults preserved");
for(const section of ["Websites","Presets","Behavior","Diagnostics","About"]){
 await options.getByRole("button",{name:section,exact:true}).click();
 await expect(options.getByRole("heading",{name:section,exact:true})).toBeVisible();
}
checks.push("All six settings sections load from the ZIP");
// Setup opens on installation: website access, picture quality per engine and how to start.
const setup=await context.newPage();await setup.goto(`chrome-extension://${id}/setup.html`);
await expect(setup.getByRole("heading",{name:"Set up WebScaly",exact:true})).toBeVisible();
await expect(setup.getByRole("radiogroup",{name:"Website access",exact:true}).getByRole("radio")).toHaveCount(2);
for(const engine of ["Spatial Detail","Anime4K","FSRCNNX"])await expect(setup.getByRole("radiogroup",{name:`Quality level for ${engine}`,exact:true})).toBeVisible();
await setup.close();
checks.push("Setup page loads from the ZIP with website access and per-engine quality");
const flag=options.getByRole("img",{name:"🇮🇹",exact:true});
await expect.poll(()=>flag.evaluate(img=>img.complete&&img.naturalWidth>0)).toBe(true);
await expect(options.getByRole("img",{name:"PayPal donation QR code",exact:true})).toBeHidden();
await options.getByRole("button",{name:"Support WebScaly",exact:true}).press("Enter");
const qr=options.getByRole("img",{name:"PayPal donation QR code",exact:true});
await expect(qr).toBeVisible();
await expect.poll(()=>qr.locator("img").evaluate(img=>img.complete&&img.naturalWidth===815)).toBe(true);
checks.push("About flag and hidden/revealed QR assets work");
await options.screenshot({path:"test-results/packaged-about.png",animations:"disabled"});
const popup=await context.newPage();await popup.goto(`chrome-extension://${id}/popup.html`);
await expect(popup.getByRole("button",{name:"Settings",exact:true})).toBeVisible();
const dims=await popup.locator("main.popup").evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,scroll:el.scrollHeight-el.clientHeight}));
assert.equal(dims.width,360);assert(dims.height<=600&&dims.scroll<=1);
const icon=await popup.getByRole("button",{name:"Settings",exact:true}).locator("svg").evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}));
assert.equal(icon.width,icon.height);assert.equal(icon.width,20);
checks.push("Compact popup and square gear preserved");
for(const entry of ["viewer.html","lab.html","benchmark.html"]){
 const page=await context.newPage();await page.goto(`chrome-extension://${id}/${entry}`);
 await page.waitForLoadState("networkidle");await page.close();
}
checks.push("Viewer and diagnostic entry points load");
assert.deepEqual(badRequests,[]);assert.deepEqual(errors,[]);
checks.push("No missing resources, page errors or external HTTP requests");
const result={version,recursiveAudit:"passed",checks,extensionSha256:createHash("sha256").update(bytes).digest("hex")};
await writeFile("test-results/package-verification.json",JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify(result,null,2));
}finally{await context.close();}
