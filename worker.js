const TARGET = "kickru.com";
const HOST_RE = /^(?:www\.)?kickru\.com$/;
const RE = /(?:www\.)?kickru\.com/g;
const PREFIX = "/~/";

// 정적 파일 캐시: Cloudflare 엣지 캐시를 사용 (css, js, 이미지, 폰트)
const STATIC_EXT = /\.(?:css|js|mjs|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot)$/i;
const STATIC_TTL = 600; // 초

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

let keyCache = null;
async function getKeys(secret) {
  if (keyCache && keyCache.secret === secret) return keyCache.keys;
  const h = (s) => crypto.subtle.digest("SHA-256", enc.encode(s));
  const keys = {
    aes: await crypto.subtle.importKey("raw", await h(secret + ":enc"), "AES-GCM", false, ["encrypt", "decrypt"]),
    mac: await crypto.subtle.importKey("raw", await h(secret + ":iv"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
  };
  keyCache = { secret, keys };
  return keys;
}

// 같은 경로는 항상 같은 암호문이 나오게 해서 브라우저 캐시가 동작하도록 함
// 한 번 암호화한 주소는 기억해서 CPU 사용량을 줄임
const encCache = new Map();
async function encrypt(k, text) {
  const hit = encCache.get(text);
  if (hit) return hit;
  const iv = (await crypto.subtle.sign("HMAC", k.mac, enc.encode(text))).slice(0, 12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k.aes, enc.encode(text));
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(new Uint8Array(iv), 0);
  out.set(new Uint8Array(ct), 12);
  const result = b64u(out);
  if (encCache.size > 20000) encCache.clear();
  encCache.set(text, result);
  return result;
}

async function decrypt(k, token) {
  const raw = unb64u(token);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, k.aes, raw.slice(12));
  return dec.decode(pt);
}

// 원본 사이트 URL -> 암호화된 프록시 경로
async function toProxy(k, value, base) {
  if (!value) return value;
  const v = value.trim();
  if (/^(#|data:|javascript:|mailto:|tel:|blob:)/i.test(v)) return value;
  let u;
  try { u = new URL(v, base); } catch { return value; }
  if (!HOST_RE.test(u.hostname)) return value;
  return PREFIX + (await encrypt(k, u.pathname + u.search)) + u.hash;
}

class AttrRewriter {
  constructor(attr, k, base) { this.attr = attr; this.k = k; this.base = base; }
  async element(el) {
    const v = el.getAttribute(this.attr);
    if (v) el.setAttribute(this.attr, await toProxy(this.k, v, this.base));
  }
}

class SrcsetRewriter {
  constructor(k, base) { this.k = k; this.base = base; }
  async element(el) {
    const v = el.getAttribute("srcset");
    if (!v) return;
    const parts = await Promise.all(
      v.split(/,\s+/).map(async (p) => {
        const [u, ...rest] = p.trim().split(/\s+/);
        return [await toProxy(this.k, u, this.base), ...rest].join(" ");
      })
    );
    el.setAttribute("srcset", parts.join(", "));
  }
}

export default {
  async fetch(request, env) {
    if (!env.KEY) return new Response("KEY secret is not set", { status: 500 });

    const url = new URL(request.url);
    if (url.pathname === "/healthz") return new Response("ok");

    const k = await getKeys(env.KEY);
    const proxyHost = url.host;

    // 암호화된 경로는 복호화, 아니면 일반 경로로 처리(JS가 동적으로 만든 요청 대비)
    let realPath = url.pathname + url.search;
    if (url.pathname.startsWith(PREFIX)) {
      try { realPath = await decrypt(k, url.pathname.slice(PREFIX.length)); }
      catch { return new Response("Bad request", { status: 400 }); }
    }
    const target = new URL("https://" + TARGET + realPath);

    // 정적 파일은 쿠키 없이 요청해서 엣지 캐시에 저장 (Range 요청 제외)
    const isStatic =
      request.method === "GET" && !request.headers.has("range") && STATIC_EXT.test(target.pathname);

    const headers = new Headers(request.headers);
    for (const h of ["cf-connecting-ip", "x-forwarded-for", "x-forwarded-proto", "x-real-ip", "true-client-ip"]) {
      headers.delete(h);
    }
    headers.set("Origin", `https://${TARGET}`);
    headers.set("Referer", `https://${TARGET}/`);
    if (isStatic) {
      headers.delete("cookie");
      headers.delete("authorization");
    }

    const init = {
      method: request.method,
      headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
      redirect: "manual",
    };
    if (isStatic) {
      init.cf = {
        cacheEverything: true,
        cacheTtlByStatus: { "200-299": STATIC_TTL, "404": 1, "500-599": 0 },
      };
    }

    const res = await fetch(target.toString(), init);

    const out = new Headers(res.headers);
    out.delete("content-security-policy");
    out.delete("content-security-policy-report-only");
    out.delete("x-frame-options");
    out.delete("strict-transport-security");

    // 쿠키 도메인 제거
    const cookies = res.headers.getSetCookie?.() || [];
    if (cookies.length) {
      out.delete("set-cookie");
      for (const c of cookies) out.append("set-cookie", c.replace(/;\s*Domain=[^;]+/i, ""));
    }

    // 리다이렉트도 암호화된 주소로
    const loc = out.get("location");
    if (loc) {
      out.set("location", await toProxy(k, loc, target.href));
      return new Response(null, { status: res.status, headers: out });
    }

    // 브라우저 캐시용 헤더 (원본에 없을 때만)
    if (isStatic && res.status === 200 && !out.has("cache-control")) {
      out.set("cache-control", `public, max-age=${STATIC_TTL}`);
    }

    // 본문이 없는 응답
    if (request.method === "HEAD" || [101, 204, 205, 304].includes(res.status)) {
      return new Response(null, { status: res.status, headers: out });
    }

    const type = out.get("content-type") || "";

    if (/text\/html/i.test(type)) {
      out.delete("content-length");
      out.delete("content-encoding");
      const base = target.href;
      const rw = new HTMLRewriter()
        .on("a[href], link[href]", new AttrRewriter("href", k, base))
        .on("script[src], img[src], iframe[src], source[src], video[src], audio[src], embed[src]", new AttrRewriter("src", k, base))
        .on("form[action]", new AttrRewriter("action", k, base))
        .on("video[poster]", new AttrRewriter("poster", k, base))
        .on("[data-src]", new AttrRewriter("data-src", k, base))
        .on("[data-href]", new AttrRewriter("data-href", k, base))
        .on("img[srcset], source[srcset]", new SrcsetRewriter(k, base))
        .on("script[integrity], link[integrity]", { element: (el) => el.removeAttribute("integrity") });

      let body = await rw.transform(new Response(res.body, { status: res.status, headers: out })).text();
      body = body.replace(RE, proxyHost); // 인라인 스크립트 등에 남은 도메인
      return new Response(body, { status: res.status, headers: out });
    }

    if (/javascript|json|css|xml|text\//i.test(type)) {
      out.delete("content-length");
      out.delete("content-encoding");
      const body = (await res.text()).replace(RE, proxyHost);
      return new Response(body, { status: res.status, headers: out });
    }

    // 이미지, 영상 등은 그대로 스트리밍
    return new Response(res.body, { status: res.status, headers: out });
  },
};
