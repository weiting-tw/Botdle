// Says what is going on while app.js is on its way, which on a phone takes a second. No module, so that it is said
// in the first picture the browser draws. It stands right after #loading in index.html, and app.js takes over from it.
(() => {
  // The words are those of locales/, which take longer to arrive: web/tests/loading.test.mjs compares them.
  const WORDS = {
    "zh-Hant": { "loading": "載入中…", "login.opening": "正在打開登入…", "login.busy": "正在登入…", "login.expired": "這個登入連結已經失效。登入過、重寄過，或超過 1 小時，都不能再用。請再寄一次。", "login.error": "登入沒有成功：{why}。請再寄一次登入連結。" },
    en: { "loading": "Loading…", "login.opening": "Opening the sign-in…", "login.busy": "Signing you in…", "login.expired": "This sign-in link no longer works. It ends once you have signed in, after a newer email, or after 1 hour. Send a new one.", "login.error": "Sign-in didn't work: {why}. Send a new sign-in link." },
  }[document.documentElement.lang]; // early.js
  const link = new URLSearchParams(location.hash.slice(1)), box = document.getElementById("loading"), says = document.getElementById("loading-text");
  const signingIn = link.has("access_token"), asks = link.has("token_hash"), failed = link.has("error"), code = link.get("error_code") || "", why = link.get("error_description") || code;
  let signedIn = false, side = null;
  try { signedIn = Object.keys(localStorage).some((k) => /^sb-.+-auth-token$/.test(k)); side = localStorage.getItem("botdle.side"); } catch { /* storage may be blocked */ }
  says.removeAttribute("data-i18n"); // i18n.js would put the usual words back
  says.textContent = failed ? (/expired|otp/i.test(code + why) ? WORDS["login.expired"] : WORDS["login.error"].replace("{why}", () => why))
    : signingIn ? WORDS["login.busy"] : asks && !signedIn ? WORDS["login.opening"] : WORDS["loading"]; // asks: app.js has them press a button first
  // The outline of the main page, for whoever gets there.
  box.classList.toggle("frame", !failed && (signingIn || signedIn));
  box.classList.toggle("over", failed);
  box.classList.toggle("no-side", side === "off");
})();
