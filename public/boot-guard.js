/* Loaded before the app. If the app crashes while starting, a blank page helps nobody: say what happened, send a report (no project contents) and offer a way forward.
   Plain old JavaScript on purpose: it has to run even when the app's own code cannot. The app marks itself started with __cbBoot.booted(). */
(function () {
  var done = false, sent = {}, count = 0, shown = false, quiet = /ResizeObserver loop|Script error\.?$|Non-Error promise|NetworkError|Failed to fetch$|Load failed$|AbortError/i;
  function build() { var s = document.querySelector('script[src*="/assets/main-"]'), m = s && /main-([\w]+)\.js/.exec(s.src); return m ? m[1] : ''; }
  function send(message, stack, feature) {
    message = String(message || 'Unknown error'); if (quiet.test(message) || count >= 6) return; var key = (feature || '') + '|' + message; if (sent[key]) return; sent[key] = 1; count++;
    try {
      var body = JSON.stringify({ message: message.slice(0, 300), stack: String(stack || '').slice(0, 1500), feature: feature || '', build: build(), page: location.pathname.slice(0, 60), ua: navigator.userAgent.slice(0, 160) });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/crash', new Blob([body], { type: 'application/json' }));
      else fetch('/api/crash', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body, keepalive: true });
    } catch (e) { /* reporting must never break the page */ }
  }
  function keysOf(prefixes) { var out = []; try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (prefixes.some(function (p) { return k.indexOf(p) === 0; })) out.push(k); } } catch (e) { /* storage blocked */ } return out; }
  function backup() {
    var all = {}; keysOf(['circuitbench:', 'virtual-lab:']).forEach(function (k) { all[k] = localStorage.getItem(k); });
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(all)], { type: 'application/json' })); a.download = 'circuitbench-backup.json'; a.click();
  }
  function setAside() {                                           // never delete: copy to a quarantine key, then remove the original so the next start is clean
    var stamp = Date.now(); keysOf(['circuitbench:robot-scene:']).forEach(function (k) { try { localStorage.setItem('circuitbench:quarantine:' + stamp + ':' + k, localStorage.getItem(k)); localStorage.removeItem(k); } catch (e) { /* full */ } });
  }
  function go(extra) { var u = new URL(location.href); u.searchParams.delete('safe'); if (extra) u.searchParams.set('safe', '1'); location.href = u.toString(); }
  function screen(why) {
    if (shown || done) return; shown = true;
    var box = document.createElement('div'); box.id = 'cbCrash'; box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-label', 'CircuitBench could not start');
    box.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#0c0b08;color:#f3efe4;display:grid;place-items:center;padding:20px;font:15px/1.5 system-ui,sans-serif';
    var card = document.createElement('div'); card.style.cssText = 'max-width:460px;width:100%';
    var h = document.createElement('h1'); h.textContent = 'CircuitBench hit a problem starting up'; h.style.cssText = 'font-size:22px;margin:0 0 8px';
    var p = document.createElement('p'); p.textContent = 'Your projects are still saved on this device. A short report (no project contents) was sent so it can be fixed. ' + (why || ''); p.style.cssText = 'margin:0 0 16px;color:#cfc8b4';
    card.append(h, p);
    function btn(label, fn, main) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.style.cssText = 'display:block;width:100%;text-align:left;margin:0 0 8px;padding:10px 14px;border-radius:10px;border:1px solid ' + (main ? '#e8b93a' : '#4a4535') + ';background:' + (main ? '#e8b93a' : 'transparent') + ';color:' + (main ? '#1a1608' : '#f3efe4') + ';font:inherit;cursor:pointer'; b.addEventListener('click', fn); card.append(b); }
    btn('Try again', function () { go(false); }, true);
    btn('Open in safe mode (turns off the optional features)', function () { go(true); });
    btn('Set my 3D scenes aside and try again (they are kept, not deleted)', function () { setAside(); go(false); });
    btn('Download a backup of my projects', backup);
    btn('Keep waiting (it may still be loading)', function () { shown = false; box.remove(); });
    box.append(card); document.body.append(box);
  }
  window.addEventListener('error', function (e) {
    send(e.message || (e.error && e.error.message), e.error && e.error.stack, done ? '' : 'startup');
    if (!done && !quiet.test(e.message || '')) setTimeout(function () { if (!done) screen(''); }, 4000);
  });
  window.addEventListener('unhandledrejection', function (e) { var r = e.reason; send((r && r.message) || r, r && r.stack, done ? '' : 'startup'); });
  window.__cbBoot = { booted: function () { done = true; var b = document.getElementById('cbCrash'); if (b) b.remove(); }, report: send, screen: screen, backup: backup, setAside: setAside };
})();
