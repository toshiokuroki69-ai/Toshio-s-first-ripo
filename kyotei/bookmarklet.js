// Builds the "オッズ取込" bookmarklet. Shared by the app and the setup guide so both hand out the same code.
// On the official 3連単 odds page (PC版) it reads the 120 odds cells and opens the app with them in the URL hash.
(function (root) {
  "use strict";
  function appUrl() {
    return new URL("./", location.href).href; // the kyotei/ folder (index.html)
  }
  function bookmarkletCode() {
    return "javascript:(function(){var e=document.querySelectorAll('td.oddsPoint');" +
      "if(e.length!==120){alert('ボートレース公式の3連単オッズのページで使ってください');return}" +
      "var v=[].map.call(e,function(x){return x.textContent.replace(/[^0-9.]/g,'')||'0'}).join('_');" +
      "var q=new URLSearchParams(location.search);" +
      `location.href='${appUrl()}#odds='+[q.get('jcd'),q.get('rno'),q.get('hd'),v,Date.now()].join(',')})();`;
  }
  root.KyoteiBookmarklet = { appUrl, bookmarkletCode };
})(window);
