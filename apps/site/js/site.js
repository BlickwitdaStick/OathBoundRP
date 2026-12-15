(function () {
  var REPO = 'BlickwitdaStick/OathBoundRP';
  var RELEASES = 'https://github.com/' + REPO + '/releases/latest';

  // Mobile menu
  var toggle = document.querySelector('.nav-toggle');
  var nav = document.querySelector('.nav');
  if (toggle && nav) {
    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // Download buttons point at the releases page until we know the newest
  // launcher installer, then straight at the .exe.
  var buttons = document.querySelectorAll('[data-download]');
  var labels = document.querySelectorAll('[data-launcher-version]');
  if (!buttons.length && !labels.length) return;

  buttons.forEach(function (b) { b.href = RELEASES; });

  fetch('https://api.github.com/repos/' + REPO + '/releases?per_page=30', {
    headers: { Accept: 'application/vnd.github+json' }
  })
    .then(function (r) { return r.ok ? r.json() : []; })
    .then(function (releases) {
      var best = null;
      releases.forEach(function (rel) {
        if (rel.draft || rel.prerelease) return;
        (rel.assets || []).forEach(function (a) {
          var m = /Launcher[ .]Setup[ .](\d+)\.(\d+)\.(\d+)\.exe$/i.exec(a.name);
          if (!m) return;
          var v = [+m[1], +m[2], +m[3]];
          if (!best || newer(v, best.v)) best = { v: v, url: a.browser_download_url };
        });
      });
      if (!best) return;
      buttons.forEach(function (b) { b.href = best.url; });
      labels.forEach(function (l) { l.textContent = 'Launcher ' + best.v.join('.') + ' for Windows'; });
    })
    .catch(function () { /* keep the releases page link */ });

  function newer(a, b) {
    for (var i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return false;
  }
})();
