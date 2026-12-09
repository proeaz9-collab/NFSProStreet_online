/*! coi-serviceworker v0.1.7 - Guido Zuidhof, MIT License */
let coepCredentialless = false;
if (typeof window === 'undefined') {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

  self.addEventListener("message", (ev) => {
    if (!ev.data) {
      return;
    } else if (ev.data.type === "deregister") {
      self.registration
        .unregister()
        .then(() => {
          return self.clients.matchAll();
        })
        .then((clients) => {
          clients.forEach((client) => client.navigate(client.url));
        });
    } else if (ev.data.type === "coepCredentialless") {
      coepCredentialless = ev.data.value;
    }
  });

  self.addEventListener("fetch", function (event) {
    const r = event.request;
    if (r.cache === "only-if-cached" && r.mode !== "same-origin") {
      return;
    }

    const request = (coepCredentialless && r.mode === "no-cors")
      ? new Request(r, {
        credentials: "omit",
      })
      : r;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.status === 0) {
            return response;
          }

          const newHeaders = new Headers(response.headers);
          newHeaders.set("Cross-Origin-Embedder-Policy",
            coepCredentialless ? "credentialless" : "require-corp"
          );
          if (!coepCredentialless) {
            newHeaders.set("Cross-Origin-Opener-Policy", "same-origin");
          }
          newHeaders.set("Cross-Origin-Resource-Policy", "cross-origin");

          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: newHeaders,
          });
        })
        .catch((e) => { console.error(e); return Response.error(); })
    );
  });
} else {
  (() => {
    const reloader = () => {
      window.sessionStorage.setItem("coiReloadedBySelf", "true");
      window.location.reload();
    };

    if ("serviceWorker" in navigator) {
      const currentScript = document.currentScript;
      const src = currentScript && currentScript.src ? currentScript.src : "coi-serviceworker.js";

      navigator.serviceWorker.register(src).then(
        (registration) => {
          registration.addEventListener("updatefound", () => {
            reloader();
          });

          if (registration.active && !navigator.serviceWorker.controller) {
            reloader();
          }
        },
        (err) => {
          console.error("COOP/COEP Service Worker failed to register:", err);
        }
      );
    }
  })();
}
