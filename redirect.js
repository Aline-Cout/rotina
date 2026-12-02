/* O Revezo mudou de endereço: https://aline-cout.github.io/
 * Desliga o service worker antigo deste caminho e leva a pessoa para o novo
 * endereço, mantendo o #trecho (ex.: #excluir-conta). Mesmo domínio: os dados
 * guardados no aparelho continuam valendo. */
(function () {
  var page = document.documentElement.getAttribute('data-page') || '';
  var target = 'https://aline-cout.github.io/' + page + location.hash;
  var done = false;
  function go() { if (!done) { done = true; location.replace(target); } }
  setTimeout(go, 1500);
  try {
    navigator.serviceWorker.getRegistrations().then(function (regs) {
      return Promise.all(regs.filter(function (r) { return r.scope.indexOf('/rotina/') > -1; })
        .map(function (r) { return r.unregister(); }));
    }).then(go, go);
  } catch (e) { go(); }
})();
