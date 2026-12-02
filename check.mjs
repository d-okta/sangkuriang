import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Jalankan: node check.mjs. CHROME_PATH dapat menunjuk lokasi Chrome lain.
const profile = await mkdtemp(join(tmpdir(), "sangkuriang-check-"));
const browser = spawn(process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", [
  "--headless=new", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"
], { stdio: ["ignore", "ignore", "pipe"] });
let socket;
const timeout = setTimeout(() => { browser.kill(); throw new Error("Pemeriksaan browser melewati 30 detik."); }, 30000);

try {
  const address = await new Promise((resolve, reject) => {
    let output = "";
    browser.on("error", reject);
    browser.on("exit", (code) => reject(new Error(`Chrome berhenti: ${code}`)));
    browser.stderr.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) resolve(match[1]);
    });
  });
  socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let sequence = 0;
  let sessionId;
  const pending = new Map();
  const errors = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.text);
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push("console.error");
    if (!message.id) return;
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: new URL("index.html", import.meta.url).href });
  await evaluate("new Promise(resolve => { if (document.readyState === 'complete') resolve(); else window.addEventListener('load', resolve, {once:true}); })");
  assert.equal(await evaluate("document.documentElement.lang"), "jv");
  assert.equal(await evaluate("document.querySelector('[data-language=\"jv\"]').getAttribute('aria-pressed')"), "true");
  assert.equal(await evaluate("document.querySelector('[data-i18n=\"paragraph1\"]').textContent"), await evaluate("javanese.paragraph1"));
  assert.equal(await evaluate("document.querySelector('.language-switch').hidden"), false);
  assert.equal(await evaluate("document.querySelector('.story-illustration img').complete && document.querySelector('.story-illustration img').naturalWidth > 0"), true, "Ilustrasi gagal dimuat");
  assert.equal(await evaluate("document.querySelector('.story-illustration img').alt"), await evaluate("javanese.illustrationAlt"));
  assert.equal(await evaluate("[...textElements, ...labelElements].every(el => typeof javanese[el.dataset.i18n || el.dataset.i18nAria] === 'string')"), true);
  await evaluate("changeLanguage('id')");
  await evaluate("changeLanguage('jv', true)");
  assert.equal(await evaluate("languageAnimation.effect.getTiming().duration"), 220);
  await evaluate("changeLanguage('id')");
  const original = await evaluate("[...textElements].map(el => el.textContent)");

  for (const width of [320, 390, 768, 1280]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const language of ["jv", "id"]) {
      const point = await evaluate(`(() => { const button = document.querySelector('[data-language="${language}"]'); button.scrollIntoView({behavior:'instant'}); const r = button.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point });
      assert.equal(await evaluate("document.documentElement.lang"), language);
      assert.equal(await evaluate("document.querySelector('.story-illustration img').alt"), await evaluate(`translations['${language}'].illustrationAlt`));
      assert.equal(await evaluate(`document.querySelector('[data-language="${language}"]').getAttribute('aria-pressed')`), "true");
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `Overflow: ${width}, ${language}`);
      assert.equal(await evaluate("[...languageButtons].every(b => b.getBoundingClientRect().height >= 44)"), true);
    }
  }
  assert.deepEqual(await evaluate("[...textElements].map(el => el.textContent)"), original);
  await evaluate("changeLanguage('__proto__'); changeLanguage('xx')");
  assert.equal(await evaluate("document.documentElement.lang"), "id");
  await evaluate("document.querySelector('[data-language=\"jv\"]').focus()");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  assert.equal(await evaluate("document.documentElement.lang"), "jv");
  assert.equal(await evaluate("getComputedStyle(document.activeElement).outlineStyle"), "solid");
  await evaluate("changeLanguage('id')");
  const anchors = await evaluate("[...document.querySelectorAll('a[href^=\"#\"]')].map(a => a.getAttribute('href'))");
  for (const href of anchors) {
    assert.equal(await evaluate(`(() => { const link = document.querySelector('a[href="${href}"]'); link.click(); return !!document.querySelector('${href}') && location.hash === '${href}'; })()`), true);
  }
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  assert.equal(await evaluate("getComputedStyle(document.documentElement).scrollBehavior"), "auto");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.intro-copy')).animationName"), "none");
  await evaluate("changeLanguage('jv', true)");
  assert.equal(await evaluate("document.querySelector('main').getAnimations().length"), 0);
  await evaluate("changeLanguage('id')");
  await evaluate("document.documentElement.style.fontSize='200%'");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "Overflow at 200% text size: " + await evaluate("JSON.stringify([...document.querySelectorAll('body *')].filter(el => el.getBoundingClientRect().right > innerWidth).map(el => el.tagName + '.' + el.className))"));
  await evaluate("document.documentElement.style.fontSize=''; window.scrollTo(0,0)");
  const baseSize = await evaluate("parseFloat(getComputedStyle(storyContent).fontSize)");
  await evaluate("document.querySelector('#text-larger').click()");
  assert.equal(await evaluate("document.querySelector('#text-size').textContent"), "110%");
  assert.ok(await evaluate("parseFloat(getComputedStyle(storyContent).fontSize)") > baseSize);
  await evaluate("document.querySelector('#text-smaller').click()");
  assert.equal(await evaluate("document.querySelector('#text-size').textContent"), "100%");
  await evaluate("for(let i=0;i<5;i++) document.querySelector('#text-larger').click()");
  assert.equal(await evaluate("document.querySelector('#text-size').textContent"), "130%");
  assert.equal(await evaluate("document.querySelector('#text-larger').disabled"), true);
  for (const language of ['jv', 'id']) {
    await evaluate(`changeLanguage('${language}')`);
    assert.equal(await evaluate("document.querySelector('#text-size').textContent"), "130%");
    await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 900, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, 'Overflow at largest reading size');
    for (const id of ['masa-kecil', 'perpisahan', 'pertemuan', 'syarat', 'perahu', 'pertemuan']) {
      await evaluate(`document.querySelector('#${id}').scrollIntoView({behavior:'instant'}); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
      assert.deepEqual(await evaluate("[...document.querySelectorAll('.chapter-links [aria-current]')].map(a => a.hash)"), [`#${id}`]);
    }
  }
  await evaluate("document.querySelector('#text-reset').click()");
  assert.equal(await evaluate("parseFloat(getComputedStyle(storyContent).fontSize)"), baseSize);
  assert.equal(await evaluate("document.querySelector('#text-reset').disabled"), true);
  await evaluate("document.querySelector('#pesan-moral').scrollIntoView({behavior:'instant'}); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await evaluate("document.querySelectorAll('.chapter-links [aria-current]').length"), 0);
  await evaluate("window.scrollTo({top:0,behavior:'instant'}); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await evaluate("document.querySelectorAll('.chapter-links [aria-current]').length"), 0);
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: false });
  const screenshot = join(tmpdir(), "sangkuriang-mobile.png");
  const image = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(screenshot, Buffer.from(image.data, "base64"));
  await evaluate("changeLanguage('jv'); document.querySelector('#cerita').scrollIntoView()");
  await writeFile(join(tmpdir(), "sangkuriang-story-mobile.png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await evaluate("window.scrollTo(0,0)");
  await writeFile(join(tmpdir(), "sangkuriang-desktop.png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  assert.deepEqual(errors, [], "Browser errors");
  console.log("PASS: semua terjemahan lengkap; pergantian bahasa lewat klik dan keyboard; teks Indonesia pulih; input bahasa tidak valid diabaikan.");
  console.log("PASS: navigasi internal; lebar 320/390/768/1280 di dua bahasa; target tombol; fokus keyboard; ukuran teks 200%; reduced motion; tanpa error console.");
  console.log(`Screenshot: ${screenshot}`);
  console.log("PASS: bab aktif saat gulir maju/mundur dalam dua bahasa; penanda kosong di luar cerita; A+/A−/reset; batas 100–130%; ukuran tetap saat ganti bahasa; tidak overflow pada 320px.");
} finally {
  clearTimeout(timeout);
  socket?.close();
  const closed = new Promise(resolve => browser.once("exit", resolve));
  if (browser.exitCode === null) { browser.kill(); await closed; }
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
