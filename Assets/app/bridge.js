/* SilvassaCricketStore Android bridge — canonical copy.
 *
 * The app downloads this file from https://silvassacricketstore.com/Assets/app/bridge.js at launch
 * and keeps a cached copy, falling back to its bundled one only when the site is unreachable. So a
 * fix made here reaches every installed APK without shipping a new release.
 *
 * Why it exists: the website's Google button opens a popup, and Google blocks popups inside a
 * WebView. This takes the tap over and hands it to the native Google account picker, then gives the
 * ID token back to Firebase Auth in the page.
 */
(function () {
  var A = window.SCSAndroid;
  if (!A) return;

  var FB = 'https://www.gstatic.com/firebasejs/10.14.1/';
  var pending = window.__scsPending || (window.__scsPending = {});
  window.__scsBridgeVersion = '6';

  /* True while a picker is open, so a blocked web popup and a tap cannot start two flows. */
  var inFlight = false;

  /* Firebase is loaded once and reused. It is started as soon as this file is injected, so the two
     modules are already on the phone by the time the customer taps the Google button. */
  var modulesPromise = null;
  function firebaseModules() {
    if (!modulesPromise) {
      modulesPromise = Promise.all([
        import(FB + 'firebase-app.js'),
        import(FB + 'firebase-auth.js')
      ]).catch(function (e) {
        modulesPromise = null;
        throw e;
      });
    }
    return modulesPromise;
  }
  firebaseModules().catch(function () { /* offline: retried on tap */ });

  /* ---- native <-> page handshake -------------------------------------------
     These are redefined whenever a newer copy of this file is injected. Requests are tracked in a
     shared object, so a request started by the previous copy still completes. */
  window.__scsGoogleToken = function (id, token) {
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    p.ok(token);
  };

  window.__scsGoogleError = function (id, code) {
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    p.fail(code || 'native-unknown');
  };

  function nativeToken() {
    return new Promise(function (ok, fail) {
      var id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      var settled = false;
      function done(fn, value) {
        if (settled) return;
        settled = true;
        fn(value);
      }
      pending[id] = {
        ok: function (t) { done(ok, t); },
        fail: function (code) { done(fail, new Error(code)); }
      };
      try {
        A.googleSignIn(id);
      } catch (e) {
        delete pending[id];
        done(fail, new Error('native-unavailable'));
        return;
      }
      setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          done(fail, new Error('native-timeout'));
        }
      }, 45000);
    });
  }

  /** Called by the app when it blocks Google's web sign-in page (accounts.google.com). */
  window.__scsNativeFromPopup = function () {
    if (inFlight) return;
    googleSignIn();
  };

  /* ---- login page helpers -------------------------------------------------- */
  function mode() {
    var seg = document.getElementById('seg');
    return seg && seg.dataset.mode ? seg.dataset.mode : 'signin';
  }

  function accepted() {
    var tc = document.getElementById('tc');
    return !!(tc && tc.checked && mode() === 'signup');
  }

  function message(text, ok) {
    var el = document.getElementById('msg');
    if (!el) { if (A.toast) A.toast(text); return; }
    el.textContent = text;
    el.className = 'msg show ' + (ok ? 'ok' : 'err');
  }

  function clearMessage() {
    var el = document.getElementById('msg');
    if (el) el.className = 'msg';
    var row = document.getElementById('tcRow');
    if (row) row.classList.remove('bad');
  }

  function setLoading(on) {
    var b = document.getElementById('bGoogle');
    if (!b) return;
    b.classList.toggle('loading', !!on);
    b.disabled = !!on;
  }

  function explain(res) {
    var code = res && res.message ? res.message : '';
    var firebase = res && res.code ? res.code : '';
    var texts = {
      'native-cancelled': '',
      'native-nocredential': 'Google did not return an account for this app. Check that your Google accounts are added under Settings → Accounts on this phone, then try again — or sign in with your email and password.',
      'native-config': 'Google sign-in is not enabled for this app build yet. Please sign in with email and password, or contact support.',
      'native-unavailable': 'Google sign-in is not available on this device. Please sign in with email and password.',
      'native-timeout': 'Google sign-in timed out. Please try again.',
      'auth/network-request-failed': 'Network error. Check your connection and try again.',
      'auth/user-disabled': 'This account has been disabled. Please contact support.',
      'auth/account-exists-with-different-credential': 'An account already exists with this email using another sign-in method.',
      'auth/operation-not-allowed': 'Google sign-in is not enabled for this project. Please use email and password.'
    };
    if (texts[code] !== undefined) return texts[code];
    if (texts[firebase] !== undefined) return texts[firebase];
    return 'Google sign-in could not be completed. Please try again or use email and password.';
  }

  function homeUrl() {
    return new URL('Home/index.html', location.href).href;
  }

  async function destination(appMod, auth) {
    var home = homeUrl();
    try {
      var user = auth.currentUser;
      if (user && !user.isAnonymous) {
        var dbMod = await import(FB + 'firebase-firestore.js');
        var db = dbMod.getFirestore(appMod.getApps()[0]);
        var snap = await dbMod.getDoc(dbMod.doc(db, 'adminUsers', user.uid));
        var data = snap.exists() ? snap.data() : null;
        if (data && data.active === true && data.role) {
          return new URL('Admin/Admin.html', location.href).href;
        }
      }
    } catch (e) {
      /* role check is best effort, exactly like the website */
    }
    return home;
  }

  async function recordTerms(appMod, auth) {
    try {
      var dbMod = await import(FB + 'firebase-firestore.js');
      var db = dbMod.getFirestore(appMod.getApps()[0]);
      var patch = { termsAcceptedAt: dbMod.serverTimestamp() };
      try {
        var policy = await dbMod.getDoc(dbMod.doc(db, 'policies', 'terms'));
        if (policy.exists()) {
          var doc2 = policy.data();
          if (doc2 && doc2.updatedAt && doc2.updatedAt.toMillis) patch.termsVersion = doc2.updatedAt.toMillis();
        }
      } catch (e) { /* optional */ }
      await dbMod.setDoc(dbMod.doc(db, 'users', auth.currentUser.uid), patch, { merge: true });
    } catch (e) { /* never blocks sign-in */ }
  }

  async function googleSignIn() {
    if (mode() === 'signup' && !accepted()) {
      var row = document.getElementById('tcRow');
      if (row) row.classList.add('bad');
      message('Please accept the Terms & Conditions to create an account.');
      var tc = document.getElementById('tc');
      if (tc) tc.focus();
      return;
    }

    if (inFlight) return;
    inFlight = true;
    clearMessage();
    setLoading(true);

    /* The account picker opens right away; Firebase modules load in parallel with it. */
    var tokenPromise = nativeToken();
    tokenPromise.catch(function () { /* handled below */ });

    try {
      var mods = await firebaseModules();
      var appMod = mods[0];
      var authMod = mods[1];

      var apps = appMod.getApps();
      if (!apps.length) throw new Error('native-unavailable');
      var app = apps[0];
      var auth = authMod.getAuth(app);

      var idToken = await tokenPromise;
      var credential = authMod.GoogleAuthProvider.credential(idToken);
      var guest = !!(auth.currentUser && auth.currentUser.isAnonymous);
      var termsAccepted = accepted();
      var result;

      if (guest && termsAccepted) {
        try {
          result = await authMod.linkWithCredential(auth.currentUser, credential);
        } catch (linkError) {
          if (linkError && linkError.code === 'auth/credential-already-in-use') {
            var existing = authMod.GoogleAuthProvider.credentialFromError(linkError) || credential;
            result = await authMod.signInWithCredential(auth, existing);
          } else {
            throw linkError;
          }
        }
      } else {
        result = await authMod.signInWithCredential(auth, credential);
      }

      var info = authMod.getAdditionalUserInfo(result);
      var isNew = !!(info && info.isNewUser);

      if (isNew && !termsAccepted) {
        try {
          await result.user.delete();
        } catch (deleteError) {
          try { await auth.signOut(); } catch (ignored) { /* ignore */ }
        }
        var signupTab = document.getElementById('mUp');
        if (signupTab) signupTab.click();
        message('No account found for this Google login. Tick the Terms & Conditions box, then press Continue with Google to create one.');
        A.finishAuth('');
        return;
      }

      if (isNew) recordTerms(appMod, auth);

      /* The admin-role lookup is a single Firestore read; never let it hold the customer on the
         sign-in page — after 1.2 seconds we go to the store instead. */
      var url = await Promise.race([
        destination(appMod, auth),
        new Promise(function (resolve) { setTimeout(resolve, 1200, homeUrl()); })
      ]);
      A.finishAuth(url);
    } catch (error) {
      var text = explain(error);
      if (text) message(text);
      A.finishAuth('');
    } finally {
      inFlight = false;
      setLoading(false);
    }
  }

  /* ---- take the tap over from the page ------------------------------------
     The page assigns `bGoogle.onclick`; replacing that property wins over it. The capture-phase
     trap covers pages that use addEventListener instead, and stops the page's popup handler. */
  function guard(event) {
    var target = event.target;
    var button = target && target.closest ? target.closest('#bGoogle') : null;
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
    if (button.disabled) return;
    googleSignIn();
  }

  function nativeClick(event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (this && this.disabled) return;
    googleSignIn();
  }

  function takeOver() {
    var button = document.getElementById('bGoogle');
    if (!button) return false;
    if (button.__scsNative) return true;
    button.__scsNative = true;
    // The page's sign-in script is a module, so it can assign `bGoogle.onclick` after this file
    // has been injected and would overwrite a plain assignment. Redefining the property makes
    // the page's own assignment land on a no-op setter, so the native picker always wins.
    try {
      Object.defineProperty(button, 'onclick', {
        configurable: true,
        enumerable: true,
        get: function () { return nativeClick; },
        set: function () { /* the page's web-popup handler is ignored inside the app */ }
      });
    } catch (e) {
      button.onclick = nativeClick;
    }
    return true;
  }

  takeOver();
  document.addEventListener('DOMContentLoaded', takeOver);
  /* Retry briefly: the module script builds/attaches handlers asynchronously after injection. */
  [50, 250, 800, 2000].forEach(function (delay) { setTimeout(takeOver, delay); });
  if (!window.__scsClickTrap) {
    window.__scsClickTrap = true;
    document.addEventListener('click', guard, true);
  }
})();
