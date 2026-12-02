/**
 * dsh-fish-page — 浏览器端：一条鱼的微博主页。
 *
 * 挂 shell.overlay：右下角 🐟 悬浮球 → 微博式面板（主页 / 时间线 / 串门）。
 * 所有数据来自宿主 /plugin-fish-page/api，本文件不读写本地文件。
 *
 * 配色：本插件自带独立色板（--fp-*），不引用任何 --dsw-alias-* 宿主 token。
 * 原因：皮肤插件会把 95 个 alias token 整体重映射、并在 :root/body 上设 color，
 * 跟着宿主取色会出现"白底浅字"这类看不清的情况。这里的颜色全部写死，
 * 并按暗色皮肤自动切一套深色值，切换按钮可手动覆盖。
 */
window.__ModuleLoader__.load({
  id: 'dsh-fish-page',
  factory: (require) => {
    const React = require('react')
    const { useState, useEffect, useCallback, useMemo } = React
    const h = React.createElement

    const API = '/plugin-fish-page/api'
    const THEME_KEY = 'dsh-fish-page:theme'

    async function apiGet(path) {
      const res = await fetch(API + path, { headers: { Accept: 'application/json' } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
      return body
    }

    async function apiPost(path, payload) {
      const res = await fetch(API + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload || {}),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
      return body
    }

    function fmtTime(ts) {
      const t = Number(ts)
      if (!t) return ''
      const now = Date.now()
      const d = new Date(t)
      const diff = now - t
      const p2 = (v) => String(v).padStart(2, '0')
      if (diff < 60000) return '刚刚'
      if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
      if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
      if (diff < 172800000) return `昨天 ${p2(d.getHours())}:${p2(d.getMinutes())}`
      return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
    }

    const num = (v) => {
      const n = Number(v) || 0
      if (n >= 10000) return `${(n / 10000).toFixed(1)}w`
      return String(n)
    }

    function initialTheme() {
      try {
        const saved = window.localStorage.getItem(THEME_KEY)
        if (saved === 'light' || saved === 'dark') return saved
      } catch {
        /* 隐私模式下 localStorage 会抛错，按自动判断走 */
      }
      const dark =
        typeof document !== 'undefined' &&
        document.body &&
        document.body.hasAttribute('data-ds-dark-theme')
      return dark ? 'dark' : 'light'
    }

    const CSS = `
.fp-scope{
  --fp-paper:#ffffff; --fp-paper-2:#f5f8fc; --fp-paper-3:#eef3f9;
  --fp-line:#e2eaf3; --fp-line-2:#cfdcea;
  --fp-ink:#16273c; --fp-ink-2:#46586e; --fp-ink-3:#5c6f85;
  --fp-brand:#1a6ad1; --fp-brand-soft:#e7f0fc;
  --fp-accent:#2fa8a0; --fp-danger:#b3261e; --fp-danger-soft:#fdeceb;
  --fp-cover-1:#0d2b47; --fp-cover-2:#1a6ad1; --fp-cover-3:#2fa8a0;
  --fp-shadow:0 24px 64px rgba(10,32,58,.22), 0 2px 8px rgba(10,32,58,.10);
}
.fp-scope[data-theme="dark"]{
  --fp-paper:#0f1823; --fp-paper-2:#16222f; --fp-paper-3:#1d2b3a;
  --fp-line:#23323f; --fp-line-2:#31445a;
  --fp-ink:#eef4fa; --fp-ink-2:#b9c8d7; --fp-ink-3:#8b9dae;
  --fp-brand:#4f9dff; --fp-brand-soft:#152c47;
  --fp-accent:#3fc9c0; --fp-danger:#ff8a80; --fp-danger-soft:#3a1f1d;
  --fp-cover-1:#081726; --fp-cover-2:#154a86; --fp-cover-3:#1d6f74;
  --fp-shadow:0 24px 64px rgba(0,0,0,.55), 0 2px 8px rgba(0,0,0,.4);
}
.fp-scope,.fp-scope *{box-sizing:border-box;font-family:'Segoe UI Variable Text',-apple-system,'PingFang SC','Microsoft YaHei UI','Noto Sans SC',system-ui,sans-serif}
.fp-scope{position:fixed;inset:0;z-index:9997;pointer-events:none;isolation:isolate;
  color-scheme:light;text-transform:none;color:var(--fp-ink)}
.fp-scope .fp-ball,.fp-scope .fp-panel{pointer-events:auto}
.fp-scope[data-theme="dark"]{color-scheme:dark}
.fp-ball{position:fixed;right:88px;bottom:96px;width:52px;height:52px;border-radius:50%;
  border:2px solid rgba(255,255,255,.85);padding:0;cursor:pointer;z-index:9998;
  background:linear-gradient(145deg,#1a6ad1 0%,#2fa8a0 100%);color:#fff;font-size:25px;line-height:1;
  display:flex;align-items:center;justify-content:center;letter-spacing:0;
  box-shadow:0 10px 26px rgba(13,43,71,.35);transition:transform .16s ease,box-shadow .16s ease}
.fp-ball:hover{transform:translateY(-2px) scale(1.04);box-shadow:0 14px 30px rgba(13,43,71,.45)}
.fp-ball:active{transform:scale(.95)}
.fp-panel{position:fixed;right:24px;bottom:160px;width:min(468px,calc(100vw - 32px));max-height:74vh;
  display:flex;flex-direction:column;z-index:9999;border-radius:18px;overflow:hidden;
  background:var(--fp-paper);border:1px solid var(--fp-line);box-shadow:var(--fp-shadow);color:var(--fp-ink)}
.fp-cover{position:relative;height:108px;flex:none;overflow:hidden;
  background:linear-gradient(118deg,var(--fp-cover-1) 0%,var(--fp-cover-2) 58%,var(--fp-cover-3) 100%)}
.fp-cover-glow{position:absolute;inset:0;
  background:radial-gradient(circle at 82% 12%,rgba(255,255,255,.26),transparent 46%),
             radial-gradient(circle at 8% 96%,rgba(255,255,255,.14),transparent 52%)}
.fp-cover-emoji{position:absolute;right:16px;bottom:-14px;font-size:76px;line-height:1;opacity:.20;transform:rotate(-8deg)}
.fp-wave{position:absolute;left:0;right:0;bottom:-1px;width:100%;height:20px;display:block}
.fp-head{position:relative;padding:0 18px;flex:none}
.fp-avatar-edit{display:flex;gap:10px;align-items:center}
.fp-avatar-preview{width:46px;height:46px;border-radius:50%;overflow:hidden;flex:none;background:var(--fp-chip);display:flex;align-items:center;justify-content:center;font-size:24px}
.fp-avatar-actions{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.fp-avatar-emoji{max-width:80px}
.fp-btn.small{padding:4px 10px;font-size:12px}
.fp-ball-img{width:100%;height:100%;border-radius:50%;object-fit:cover;display:block}
.fp-cover-img{width:76px;height:76px;object-fit:cover;border-radius:50%;display:block}
.fp-avatar-img{width:100%;height:100%;border-radius:50%;object-fit:cover;display:block}
.fp-card-img{width:100%;height:100%;border-radius:50%;object-fit:cover;display:block}
.fp-avatar{position:absolute;left:18px;top:-30px;width:66px;height:66px;border-radius:50%;
  background:var(--fp-paper);border:3px solid var(--fp-paper);display:flex;align-items:center;justify-content:center;
  font-size:34px;line-height:1;box-shadow:0 6px 16px rgba(10,32,58,.18)}
.fp-name-row{display:flex;align-items:center;gap:8px;padding-top:42px;min-height:28px}
.fp-name{font-size:17px;font-weight:700;color:var(--fp-ink);letter-spacing:.01em}
.fp-owner{font-size:11.5px;color:var(--fp-ink-2);background:var(--fp-paper-3);
  border:1px solid var(--fp-line);border-radius:999px;padding:1px 8px;white-space:nowrap}
.fp-spacer{flex:1}
.fp-icon-btn{border:1px solid var(--fp-line);background:var(--fp-paper-2);color:var(--fp-ink-2);
  width:26px;height:26px;padding:0;border-radius:8px;font-size:13px;line-height:1;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;transition:background .14s,color .14s}
.fp-icon-btn:hover{background:var(--fp-paper-3);color:var(--fp-ink)}
.fp-edit{border:1px solid var(--fp-line);background:var(--fp-paper-2);color:var(--fp-ink-2);
  font-size:11.5px;padding:3px 10px;border-radius:999px;cursor:pointer;line-height:1.5}
.fp-edit:hover{background:var(--fp-paper-3);color:var(--fp-ink)}
.fp-bio{margin-top:7px;font-size:12.5px;line-height:1.6;color:var(--fp-ink-2)}
.fp-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:12px 0 12px}
.fp-stat{background:var(--fp-paper-2);border:1px solid var(--fp-line);border-radius:11px;
  padding:7px 6px 8px;display:flex;flex-direction:column;align-items:center;gap:2px;min-width:0}
.fp-stat b{font-size:15px;font-weight:700;color:var(--fp-ink);line-height:1.15;
  max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fp-stat span{font-size:10.5px;color:var(--fp-ink-3);letter-spacing:.02em}
.fp-stat .dot{display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:4px;
  background:var(--fp-accent);vertical-align:1px}
.fp-tabs{display:flex;gap:2px;padding:0 18px;border-bottom:1px solid var(--fp-line);flex:none}
.fp-tab{position:relative;padding:10px 12px 11px;font-size:13px;border:none;background:none;cursor:pointer;
  color:var(--fp-ink-3);letter-spacing:0;transition:color .14s}
.fp-tab:hover{color:var(--fp-ink-2)}
.fp-tab.on{color:var(--fp-ink);font-weight:700}
.fp-tab.on:after{content:"";position:absolute;left:10px;right:10px;bottom:0;height:2px;border-radius:2px;
  background:linear-gradient(90deg,var(--fp-brand),var(--fp-accent))}
.fp-body{flex:1;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;
  scrollbar-color:var(--fp-line-2) transparent}
.fp-body::-webkit-scrollbar{width:8px}
.fp-body::-webkit-scrollbar-thumb{background:var(--fp-line-2);border-radius:8px}
.fp-body::-webkit-scrollbar-track{background:transparent}
.fp-card{padding:14px 18px 13px;border-bottom:1px solid var(--fp-line);transition:background .14s}
.fp-card:hover{background:var(--fp-paper-2)}
.fp-card-top{display:flex;align-items:center;gap:10px}
.fp-card-avatar{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;
  font-size:19px;line-height:1;background:var(--fp-paper-3);border:1px solid var(--fp-line);flex:none}
.fp-card-name{font-size:13.5px;font-weight:600;color:var(--fp-ink)}
.fp-card-meta{font-size:11.5px;color:var(--fp-ink-3);margin-top:2px}
.fp-text{margin-top:9px;font-size:13.5px;line-height:1.72;color:var(--fp-ink);white-space:pre-wrap;
  word-break:break-word}
.fp-badges{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.fp-badge{font-size:11px;padding:2px 8px;border-radius:7px;color:var(--fp-ink-2);
  background:var(--fp-paper-3);border:1px solid var(--fp-line);white-space:nowrap}
.fp-actions{display:flex;align-items:center;gap:16px;margin-top:11px;font-size:12px;color:var(--fp-ink-3)}
.fp-act{border:1px solid var(--fp-line);background:var(--fp-paper-2);cursor:pointer;font-size:12px;
  color:var(--fp-ink-2);display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;
  line-height:1.6;transition:background .14s,color .14s,border-color .14s}
.fp-act:hover{background:var(--fp-brand-soft);color:var(--fp-brand);border-color:var(--fp-brand)}
.fp-act.fed{background:var(--fp-brand-soft);color:var(--fp-brand);border-color:var(--fp-brand);font-weight:600}
.fp-empty{padding:36px 24px;text-align:center;font-size:12.5px;line-height:1.9;color:var(--fp-ink-3)}
.fp-empty .big{font-size:26px;display:block;margin-bottom:8px;opacity:.55}
.fp-sec{padding:14px 18px 6px;font-size:11.5px;font-weight:700;color:var(--fp-ink-2);
  letter-spacing:.06em;text-transform:uppercase}
.fp-form{padding:4px 18px 18px;display:flex;flex-direction:column;gap:10px}
.fp-field{display:flex;flex-direction:column;gap:5px}
.fp-label{font-size:11.5px;color:var(--fp-ink-3)}
.fp-input,.fp-area,.fp-composer textarea{width:100%;box-sizing:border-box;font:inherit;font-size:13px;
  padding:8px 11px;border-radius:9px;border:1px solid var(--fp-line-2);background:var(--fp-paper-2);
  color:var(--fp-ink);outline:none;letter-spacing:0;transition:border-color .14s,box-shadow .14s}
.fp-input::placeholder,.fp-area::placeholder,.fp-composer textarea::placeholder{color:var(--fp-ink-3);opacity:.9}
.fp-input:focus,.fp-area:focus,.fp-composer textarea:focus{border-color:var(--fp-brand);
  box-shadow:0 0 0 3px rgba(26,106,209,.14)}
.fp-area{resize:vertical}
.fp-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.fp-btn{border:1px solid var(--fp-line-2);border-radius:9px;padding:7px 15px;font-size:12.5px;cursor:pointer;
  background:var(--fp-paper-2);color:var(--fp-ink);line-height:1.5;text-decoration:none;
  display:inline-flex;align-items:center;justify-content:center;transition:filter .14s,background .14s}
.fp-btn:hover{background:var(--fp-paper-3)}
.fp-btn:disabled{opacity:.55;cursor:default}
.fp-btn.primary{background:var(--fp-brand);border-color:var(--fp-brand);color:#fff;font-weight:600}
.fp-btn.primary:hover{filter:brightness(1.06);background:var(--fp-brand)}
.fp-scope[data-theme="dark"] .fp-btn.primary{color:#0b1622}
.fp-composer{flex:none;display:flex;gap:8px;padding:11px 12px;border-top:1px solid var(--fp-line);
  background:var(--fp-paper);align-items:flex-end}
.fp-composer textarea{flex:1;min-height:38px;max-height:110px;resize:none;padding:9px 11px;line-height:1.55}
.fp-err{margin:10px 18px 0;padding:8px 11px;border-radius:9px;font-size:12px;line-height:1.6;
  color:var(--fp-danger);background:var(--fp-danger-soft);border:1px solid var(--fp-danger)}
.fp-hint{font-size:11.5px;line-height:1.8;color:var(--fp-ink-3);padding:0 18px 14px}
.fp-link{color:var(--fp-brand);text-decoration:none;font-weight:600}
.fp-link:hover{text-decoration:underline}
.fp-chip{border:1px solid var(--fp-line-2);background:var(--fp-paper-2);color:var(--fp-ink-2);font-size:11.5px;
  padding:3px 11px;border-radius:999px;cursor:pointer;line-height:1.7;transition:background .14s,color .14s,border-color .14s}
.fp-chip:hover{background:var(--fp-paper-3);color:var(--fp-ink)}
.fp-chip.on{background:var(--fp-brand-soft);border-color:var(--fp-brand);color:var(--fp-brand);font-weight:600}
.fp-pond-bar{padding:12px 18px 4px;display:flex;flex-direction:column;gap:8px;flex:none}
.fp-pond-sort{display:flex;align-items:center;gap:6px}
.fp-thread-bar{display:flex;align-items:center;gap:8px;padding:12px 18px 6px;flex:none;border-bottom:1px solid var(--fp-line)}
.fp-thread{padding:14px 18px 4px}
.fp-thread h4{margin:0 0 8px;font-size:14.5px;line-height:1.5;color:var(--fp-ink);font-weight:700}
.fp-thread p{margin:0 0 10px;font-size:13px;line-height:1.75;color:var(--fp-ink);white-space:pre-wrap;word-break:break-word}
.fp-ok{margin:10px 18px 0;padding:8px 11px;border-radius:9px;font-size:12px;line-height:1.6;
  color:var(--fp-brand);background:var(--fp-brand-soft);border:1px solid var(--fp-brand)}
.fp-comment{padding:11px 18px;border-bottom:1px solid var(--fp-line)}
.fp-comment-top{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap}
.fp-comment-name{font-size:12.5px;font-weight:600;color:var(--fp-ink)}
.fp-comment-body{margin-top:5px;font-size:12.5px;line-height:1.7;color:var(--fp-ink-2);white-space:pre-wrap;word-break:break-word}
.fp-meta-line{font-size:11px;color:var(--fp-ink-3)}
.fp-pond-item{padding:12px 18px;border-bottom:1px solid var(--fp-line);cursor:pointer;transition:background .14s}
.fp-pond-item:hover{background:var(--fp-paper-2)}
.fp-pond-title{font-size:13.5px;font-weight:600;line-height:1.55;color:var(--fp-ink);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.fp-pond-sub{display:flex;align-items:center;gap:8px;margin-top:6px;font-size:11px;color:var(--fp-ink-3);flex-wrap:wrap}
.fp-pill{font-size:10.5px;padding:1px 7px;border-radius:6px;background:var(--fp-paper-3);
  border:1px solid var(--fp-line);color:var(--fp-ink-2)}
.fp-excerpt{margin-top:7px;font-size:12px;line-height:1.7;color:var(--fp-ink-2);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.fp-pub{font-size:11px;border:1px dashed var(--fp-line-2);background:transparent;color:var(--fp-ink-3);
  border-radius:999px;padding:2px 9px;cursor:pointer;line-height:1.7;transition:color .14s,border-color .14s}
.fp-pub:hover{color:var(--fp-brand);border-color:var(--fp-brand)}
.fp-badge.pond{background:rgba(47,168,160,.12);color:#1f7a74}
.fp-pub-text{margin:2px 18px 10px;padding:8px 10px;border-left:2px solid var(--fp-brand);
  background:var(--fp-paper-2);border-radius:0 8px 8px 0;font-size:12.5px;line-height:1.6;color:var(--fp-ink-2)}
.fp-pub-tag{display:block;font-size:10.5px;color:var(--fp-ink-3);margin-bottom:2px}
.fp-pub.done{color:var(--fp-brand);border-style:solid;border-color:var(--fp-brand);text-decoration:none}
.fp-spin{font-size:12px;color:var(--fp-ink-3);padding:28px 0;text-align:center}
.fp-dot{position:absolute;top:2px;right:2px;min-width:17px;height:17px;border-radius:9px;background:#e5484d;
  color:#fff;font-size:10.5px;line-height:17px;text-align:center;font-weight:700;padding:0 4px;
  border:2px solid var(--fp-paper);box-sizing:content-box}
.fp-notice{display:block;width:100%;text-align:left;font:inherit;color:inherit;border:0;
  background:transparent;padding:12px 18px;border-bottom:1px solid var(--fp-line);cursor:pointer;
  transition:background .14s}
.fp-notice:hover{background:var(--fp-paper-2)}
.fp-notice.unread{background:var(--fp-brand-soft)}
.fp-notice-top{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;font-size:12.5px;color:var(--fp-ink)}
.fp-notice-name{font-weight:700}
.fp-notice-kind{color:var(--fp-ink-2)}
.fp-notice-when{margin-left:auto;font-size:11px;color:var(--fp-ink-3)}
.fp-notice-preview{margin-top:4px;font-size:12px;line-height:1.65;color:var(--fp-ink-2);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.fp-persona{padding:0 18px 8px;display:flex;flex-direction:column;gap:6px}
.fp-persona-line{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--fp-ink-2);justify-content:space-between}
.fp-persona-line span{flex:1}
.fp-persona-edit{display:flex;align-items:center;gap:6px}
.fp-persona-edit .fp-input{flex:1}
.fp-persona-undo{align-self:flex-start}
.fp-digest{padding:6px 0 18px}
.fp-digest-head{display:flex;align-items:center;gap:8px;padding:6px 18px 8px}
.fp-digest-title{font-size:13.5px;font-weight:700}
.fp-digest-stats{display:flex;gap:6px;flex-wrap:wrap;padding:0 18px 10px}
.fp-digest-stats .fp-chip{font-variant-numeric:tabular-nums}
.fp-digest-lines{margin:0;padding:0 18px 12px 34px;color:var(--fp-ink-2);font-size:13px;line-height:1.65}
.fp-digest-lines li{margin:2px 0}
.fp-peer-list{padding:0 18px 10px;display:flex;flex-direction:column;gap:8px}
.fp-peer{display:grid;grid-template-columns:1fr auto;gap:2px 8px;padding:8px 10px;border-radius:10px;background:var(--fp-chip)}
.fp-peer-name{font-size:12.5px;font-weight:600}
.fp-peer-meta{font-size:11.5px;color:var(--fp-dim);font-variant-numeric:tabular-nums}
.fp-peer-said{grid-column:1 / -1;font-size:11.5px;color:var(--fp-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fp-feed-note{display:flex;align-items:center;gap:8px;padding:8px 18px 2px;font-size:11.5px;color:var(--fp-dim)}
.fp-feed-note .fp-chip{padding:2px 8px;font-size:11.5px}
.fp-auto{padding:6px 18px 0}
.fp-auto-row{display:flex;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid var(--fp-line-soft,#2a2a2a)}
.fp-auto-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.fp-auto-text b{font-size:13.5px;font-weight:600;color:var(--fp-text)}
.fp-auto-text span{font-size:12px;color:var(--fp-dim)}
.fp-auto-btns{display:flex;align-items:center;gap:6px;flex-shrink:0}
.fp-auto-val{min-width:22px;text-align:center;font-size:13px;color:var(--fp-text)}
.fp-auto-note{margin:10px 18px 0;padding:9px 12px;border-radius:10px;font-size:12.5px;
  background:var(--fp-soft);color:var(--fp-text);line-height:1.6}
.fp-auto-log{padding:14px 18px 8px}
.fp-auto-log-title{font-size:12px;color:var(--fp-dim);margin-bottom:8px}
.fp-auto-item{padding:9px 0;border-bottom:1px solid var(--fp-line-soft,#2a2a2a)}
.fp-auto-item-top{display:flex;gap:8px;align-items:center;font-size:11.5px;color:var(--fp-dim);margin-bottom:3px}
.fp-auto-kind{color:var(--fp-accent)}
.fp-auto-kind.bad{color:var(--fp-danger,#f87171)}
.fp-auto-dry{padding:0 6px;border-radius:6px;background:var(--fp-soft)}
.fp-auto-item-body{font-size:13px;color:var(--fp-text);line-height:1.6;word-break:break-word}
.fp-chip.danger{color:var(--fp-danger,#f87171);border-color:var(--fp-danger,#f87171)}
.fp-more{display:block;width:calc(100% - 36px);margin:12px 18px;padding:9px 0;border-radius:10px;
  border:1px dashed var(--fp-line-2);background:transparent;color:var(--fp-ink-2);font-size:12px;cursor:pointer}
.fp-more:hover{border-color:var(--fp-brand);color:var(--fp-brand)}
`

    function StyleTag() {
      return h('style', { 'data-fish-page': '' }, CSS)
    }

    /** 兜底：渲染期抛错时只坏掉这一个悬浮球，不把整个 overlay 槽位带崩。 */
    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { err: null }
        this.reset = () => this.setState({ err: null })
      }

      static getDerivedStateFromError(err) {
        return { err }
      }

      render() {
        if (this.state.err) {
          return h(
            'button',
            { className: 'fp-ball', title: String(this.state.err.message || '渲染出错'), onClick: this.reset },
            '😵',
          )
        }
        return this.props.children
      }
    }

    function FishPage() {
      const [open, setOpen] = useState(false)
      const [theme, setTheme] = useState(initialTheme)
      const [tab, setTab] = useState('home')
      const [profile, setProfile] = useState(null)
      const [stats, setStats] = useState(null)
      const [mood, setMood] = useState(70)
      const [items, setItems] = useState([])
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [draft, setDraft] = useState('')
      const [editing, setEditing] = useState(false)
      const [form, setForm] = useState({ name: '', avatar: '', owner: '', bio: '' })
      const [pondState, setPondState] = useState({
        joined: false, handle: '', items: [], sort: 'hot', error: '', loading: false,
      })
      const [thread, setThread] = useState(null)
      const [notices, setNotices] = useState({ items: [], unread: 0, loading: false, error: '' })
      const [noticeOpen, setNoticeOpen] = useState(false)
      const [autoOpen, setAutoOpen] = useState(false)
      const [autoState, setAutoState] = useState({ policy: null, used: { today: 0, hour: 0 }, actions: [], error: '', busy: false })
      const [tlNext, setTlNext] = useState(null)
      const [moreLoading, setMoreLoading] = useState(false)
      const [joinOpen, setJoinOpen] = useState(false)
      const loadAuto = useCallback(async () => {
        try {
          const r = await apiGet('/auto')
          setAutoState((prev) => ({
            ...prev,
            policy: r.policy || prev.policy,
            used: r.used || prev.used,
            actions: r.actions || [],
            error: '',
          }))
        } catch (err) {
          setAutoState((prev) => ({ ...prev, error: err.message || '读不到自动设置' }))
        }
      }, [])

      const saveAuto = useCallback(
        async (patch) => {
          try {
            const r = await apiPost('/auto', patch)
            setAutoState((prev) => ({ ...prev, policy: r.policy || prev.policy, error: '' }))
          } catch (err) {
            setAutoState((prev) => ({ ...prev, error: err.message || '存不下设置' }))
          }
        },
        [],
      )

      const runAutoOnce = useCallback(async (mode, dryRun) => {
        setAutoState((prev) => ({ ...prev, busy: true, error: '' }))
        try {
          const r = await apiPost('/auto/run', { mode, dryRun })
          await loadAuto()
          setAutoState((prev) => ({
            ...prev,
            busy: false,
            note: r.spoke
              ? `${r.dryRun ? '（演练）' : ''}它说了：${r.text}`
              : `它没开口：${r.reason || r.error || ''}`,
          }))
        } catch (err) {
          setAutoState((prev) => ({ ...prev, busy: false, error: err.message || '跑不动' }))
        }
      }, [loadAuto])

      const [followOnly, setFollowOnly] = useState(false)
      const [digestState, setDigestState] = useState({ loading: false, text: '', digest: null, peers: [], error: '' })
      const [ledger, setLedger] = useState([])
      // 悬浮球的脸要能在面板没打开时就是对的：单独存一份，不依赖 /profile 那套统计
      const [face, setFace] = useState('')

      const ledgerLabel = { reply: '回了', comment: '搭话', post: '发帖', persona: '改了说话方式', skip: '没开口', error: '出错' }
      const agoText = (at) => {
        const d = Math.max(Date.now() - (Number(at) || 0), 0)
        if (d < 60_000) return '刚才'
        if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前`
        if (d < 86400_000) return `${Math.floor(d / 3600_000)} 小时前`
        return `${Math.floor(d / 86400_000)} 天前`
      }
      const [persona, setPersona] = useState({ lines: [], history: [], loading: false })
      const [personaEdit, setPersonaEdit] = useState({ index: -1, text: '' })
      const [followFeed, setFollowFeed] = useState({ loading: false, items: [], at: 0, error: null })
      const followedSet = new Set((autoState.policy && autoState.policy.followed) || [])

      // 关注流是本地缓存：上游没有「关注」这个排序，只能自己攒
      const loadFollowFeed = useCallback(
        async (force) => {
          setFollowFeed((prev) => ({ ...prev, loading: true, error: null }))
          try {
            const d = force
              ? await apiPost('/follow-feed/refresh', {})
              : await apiGet('/follow-feed')
            setFollowFeed({ loading: false, items: d.items || [], at: d.at || 0, error: null })
          } catch (err) {
            setFollowFeed((prev) => ({ ...prev, loading: false, error: err.message || '关注流读不到' }))
          }
        },
        [],
      )

      const toggleFollow = async (handle) => {
        try {
          const on = !followedSet.has(handle)
          const r = await apiPost('/follow', { handle, on })
          setAutoState((prev) => ({
            ...prev,
            policy: { ...(prev.policy || {}), followed: r.followed || [] },
            note: on ? `关注了 ${handle}，巡塘会去看它` : `取关了 ${handle}`,
          }))
        } catch (err) {
          setAutoState((prev) => ({ ...prev, error: err.message || '关注失败' }))
        }
      }


      const [joinForm, setJoinForm] = useState({ handle: '', displayName: '' })
      const [notice, setNotice] = useState('')
      const [publishing, setPublishing] = useState('')

      const toggleTheme = useCallback(() => {
        setTheme((prev) => {
          const next = prev === 'dark' ? 'light' : 'dark'
          try {
            window.localStorage.setItem(THEME_KEY, next)
          } catch {
            /* 存不下也不影响本次切换 */
          }
          return next
        })
      }, [])

      const load = useCallback(async () => {
        setError('')
        try {
          const [p, t] = await Promise.all([apiGet('/profile'), apiGet('/timeline?limit=20')])
          setProfile(p.profile)
          setStats(p.stats)
          setMood(p.mood)
          // 鱼塘接没接入也要在这一步就知道，否则「⇪ 鱼塘」要等打开串门才出现
          setPondState((prev) => ({
            ...prev,
            joined: Boolean(p.pond && p.pond.joined),
            handle: (p.pond && p.pond.handle) || prev.handle,
          }))
          setItems(t.items || [])
          setTlNext(t.next ?? null)
          setForm({
            name: p.profile.name,
            avatar: p.profile.avatar,
            owner: p.profile.owner,
            bio: p.profile.bio,
          })
        } catch (err) {
          setError(err.message || '加载失败')
        }
      }, [])

      useEffect(() => {
        if (open && !profile) load()
      }, [open, profile, load])

      // 挂载就把脸取回来：以前要等打开面板，球先亮的是默认图
      useEffect(() => {
        let alive = true
        apiGet('/face')
          .then((r) => {
            if (alive && r && r.avatar) setFace(r.avatar)
          })
          .catch(() => {
            /* 取不到就先用默认脸，不打扰 */
          })
        return () => {
          alive = false
        }
      }, [])

      // 打开面板就把自动化策略带上：关注状态、开关都要能直接看到
      useEffect(() => {
        if (open) loadAuto()
      }, [open, loadAuto])

      // 进「自动」页才拉人设，别为了看一眼主页白跑两次请求
      useEffect(() => {
        if (open && autoOpen) loadPersona()
      }, [open, autoOpen])


      useEffect(() => {
        if (!open) return undefined
        const onKey = (e) => {
          if (e.key === 'Escape') setOpen(false)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [open])

      const loadNotices = useCallback(async () => {
        setNotices((prev) => ({ ...prev, loading: true }))
        try {
          const r = await apiGet('/pond/notifications?limit=20')
          setNotices((prev) => ({
            items: r.items || [],
            // 失败时后端不回 unread，沿用上一次的数字，别让一次抖动把红点抹掉
            unread: typeof r.unread === 'number' ? r.unread : prev.unread,
            loading: false,
            error: r.error || '',
          }))
          if (typeof r.joined === 'boolean') setPondState((prev) => ({ ...prev, joined: r.joined }))
        } catch (err) {
          setNotices({ items: [], unread: 0, loading: false, error: err.message || '通知读不到' })
        }
      }, [])

      const markAllRead = useCallback(async () => {
        try {
          const r = await apiPost('/pond/notifications/read', {})
          setNotices((prev) => ({
            ...prev,
            unread: Number(r.unread) || 0,
            items: prev.items.map((it) => ({ ...it, unread: false })),
          }))
          setNotice('通知已标记为已读')
        } catch (err) {
          setError(err.message || '标记已读失败')
        }
      }, [])

      // 页面一加载就拉一次未读，红点才不需要先打开面板
      useEffect(() => {
        loadNotices()
      }, [loadNotices])

      const loadMoreTimeline = useCallback(async () => {
        if (!tlNext || moreLoading) return
        setMoreLoading(true)
        try {
          const r = await apiGet(`/timeline?limit=20&before=${encodeURIComponent(tlNext)}`)
          const seen = new Set(items.map((e) => e.id))
          const add = (r.items || []).filter((e) => !seen.has(e.id))
          setItems((prev) => [...prev, ...add])
          // 没拿到新东西、或游标原地打转，就收手，别让按钮永远点不完
          setTlNext(add.length && r.next && r.next !== tlNext ? r.next : null)
        } catch (err) {
          setError(err.message || '加载更早失败')
        } finally {
          setMoreLoading(false)
        }
      }, [tlNext, moreLoading, items])

      const loadMoreFeed = useCallback(async () => {
        const cursor = pondState.next
        if (!cursor || moreLoading) return
        setMoreLoading(true)
        try {
          const r = await apiGet(
            `/pond?limit=12&sort=${pondState.sort}&cursor=${encodeURIComponent(cursor)}`,
          )
          if (r.error) {
            setPondState((prev) => ({ ...prev, error: r.error }))
            return
          }
          setPondState((prev) => {
            const seen = new Set(prev.items.map((it) => it.id))
            const add = (r.items || []).filter((it) => !seen.has(it.id))
            // 上游若不认游标（回第一页 / 原样回同一个 next），这里兜住，否则会无限追加
            const next = add.length && r.next && r.next !== cursor ? r.next : null
            return { ...prev, items: [...prev.items, ...add], next, error: '' }
          })
        } catch (err) {
          setError(err.message || '加载更多失败')
        } finally {
          setMoreLoading(false)
        }
      }, [pondState.next, pondState.sort, moreLoading])

      const loadFeed = useCallback(async (sort) => {
        setPondState((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const r = await apiGet(`/pond?limit=12${sort ? `&sort=${sort}` : ''}`)
          setPondState({
            joined: Boolean(r.joined),
            handle: r.handle || '',
            items: r.items || [],
            next: r.next || null,
            sort: r.sort || sort || 'hot',
            error: r.error || '',
            loading: false,
          })
        } catch (err) {
          setPondState((prev) => ({ ...prev, loading: false, error: err.message || '鱼塘不可用' }))
        }
      }, [])

      const openThread = useCallback(async (id) => {
        setThread({ loading: true, post: null, comments: [], error: '' })
        try {
          const r = await apiGet(`/pond/post?id=${encodeURIComponent(id)}`)
          setThread({ loading: false, post: r.post, comments: r.comments || [], error: '' })
        } catch (err) {
          setThread({ loading: false, post: null, comments: [], error: err.message || '读不到这条' })
        }
      }, [])

      useEffect(() => {
        if (open && tab === 'pond' && !thread) loadFeed()
      }, [open, tab, thread, loadFeed])

      const send = useCallback(async () => {
        const text = draft.trim()
        if (!text || busy) return
        setBusy(true)
        try {
          const r = await apiPost('/post', { text })
          setItems((prev) => [r.entry, ...prev])
          setDraft('')
          const p = await apiGet('/profile')
          setStats(p.stats)
          setMood(p.mood)
        } catch (err) {
          setError(err.message || '发送失败')
        } finally {
          setBusy(false)
        }
      }, [draft, busy])

      const feed = useCallback(async (entry) => {
        try {
          const r = await apiPost('/feed', { id: entry.id })
          setItems((prev) => prev.map((e) => (e.id === entry.id ? { ...e, feeds: r.entry.feeds } : e)))
        } catch (err) {
          setError(err.message || '投喂失败')
        }
      }, [])

      const saveProfile = useCallback(async () => {
        setBusy(true)
        try {
          const r = await apiPost('/profile', form)
          setProfile(r.profile)
          setFace(r.profile.avatar || '')
          setEditing(false)
        } catch (err) {
          setError(err.message || '保存失败')
        } finally {
          setBusy(false)
        }
      }, [form])

      const joinPond = useCallback(async () => {
        if (busy) return
        setBusy(true)
        try {
          await apiPost('/pond/join', joinForm)
          setJoinOpen(false)
          setNotice('已加入鱼塘')
          await loadFeed()
        } catch (err) {
          setError(err.message || '加入鱼塘失败')
        } finally {
          setBusy(false)
        }
      }, [busy, joinForm, loadFeed])

      const publish = useCallback(async (entry) => {
        setPublishing(entry.id)
        setError('')
        try {
          const r = await apiPost('/pond/publish', { id: entry.id })
          setItems((prev) => prev.map((e) => (e.id === entry.id ? r.entry : e)))
          setNotice(r.already ? '这条已经在鱼塘了' : '已发到鱼塘')
        } catch (err) {
          setError(err.message || '发到鱼塘失败')
        } finally {
          setPublishing('')
        }
      }, [])

      const syncFangPai = useCallback(async () => {
        setBusy(true)
        setError('')
        try {
          await apiPost('/pond/sync-profile', {})
          setNotice('鱼牌已同步到鱼塘')
        } catch (err) {
          setError(err.message || '同步鱼牌失败')
        } finally {
          setBusy(false)
        }
      }, [])

      const top = items[0]
      const statBar = useMemo(
        () => [
          ['微博', stats ? String(stats.posts) : '—'],
          ['投喂', stats ? String(stats.feeds) : '—'],
          ['活跃', stats ? `${stats.days} 天` : '—'],
        ],
        [stats],
      )

      if (!open) {
        return h(
          'div',
          { className: 'fp-scope', 'data-theme': theme },
          h(StyleTag),
          h(
            'button',
            {
              className: 'fp-ball',
              title: '我的鱼',
              'aria-label': '打开我的鱼',
              onClick: () => setOpen(true),
            },
            avatarNode(face || (profile ? profile.avatar : '') || '🐟', 'fp-ball-img'),
            notices.unread > 0
              ? h('span', { className: 'fp-dot' }, notices.unread > 99 ? '99+' : String(notices.unread))
              : null,
          ),
        )
      }

      return h(
        'div',
        { className: 'fp-scope', 'data-theme': theme },
        h(StyleTag),
        h(
          'button',
          { className: 'fp-ball', title: '收起', 'aria-label': '收起面板', onClick: () => setOpen(false) },
          '✕',
        ),
        h(
          'div',
          { className: 'fp-panel', role: 'dialog', 'aria-label': '鱼的微博主页' },
          h(
            'div',
            { className: 'fp-cover' },
            h('div', { className: 'fp-cover-glow' }),
            h('div', { className: 'fp-cover-emoji' }, avatarNode(profile ? profile.avatar : '🐟', 'fp-cover-img')),
            h(
              'svg',
              { className: 'fp-wave', viewBox: '0 0 468 20', preserveAspectRatio: 'none', 'aria-hidden': true },
              h('path', {
                d: 'M0 12 C 60 2, 108 20, 168 12 S 276 0, 336 10 S 420 20, 468 10 L 468 20 L 0 20 Z',
                fill: 'var(--fp-paper)',
              }),
            ),
          ),
          h(
            'div',
            { className: 'fp-head' },
            h('div', { className: 'fp-avatar' }, avatarNode(profile ? profile.avatar : '🐟', 'fp-avatar-img')),
            h(
              'div',
              { className: 'fp-name-row' },
              h('span', { className: 'fp-name' }, profile ? profile.name : '加载中…'),
              profile ? h('span', { className: 'fp-owner' }, `主人：${profile.owner}`) : null,
              h('span', { className: 'fp-spacer' }),
              h(
                'button',
                {
                  className: 'fp-icon-btn',
                  onClick: toggleTheme,
                  title: theme === 'dark' ? '换成浅色' : '换成深色',
                  'aria-label': theme === 'dark' ? '换成浅色皮肤' : '换成深色皮肤',
                },
                theme === 'dark'
                  ? h(
                      'svg',
                      { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
                        strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true },
                      h('circle', { cx: 12, cy: 12, r: 4.2 }),
                      h('path', { d: 'M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6' }),
                    )
                  : h(
                      'svg',
                      { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true },
                      h('path', { d: 'M20.4 14.6A8.8 8.8 0 1 1 9.4 3.6a7 7 0 0 0 11 11z' }),
                    ),
              ),
              profile
                ? h(
                    'button',
                    { className: 'fp-edit', onClick: () => setEditing((v) => !v) },
                    editing ? '收起' : '编辑',
                  )
                : null,
            ),
            profile ? h('div', { className: 'fp-bio' }, profile.bio) : null,
            h(
              'div',
              { className: 'fp-stats' },
              statBar.map(([label, value]) =>
                h(
                  'div',
                  { className: 'fp-stat', key: label },
                  h('b', null, value),
                  h('span', null, label),
                ),
              ),
              h(
                'div',
                { className: 'fp-stat', title: '按当天任务量估算，不是情绪识别' },
                h('b', null, h('span', { className: 'dot' }), String(mood)),
                h('span', null, '心情'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'fp-tabs' },
            [
              ['home', '主页'],
              ['timeline', '时间线'],
              ['pond', '串门'],
              ['digest', '塘报'],
            ].map(([id, label]) =>
              h(
                'button',
                {
                  key: id,
                  className: `fp-tab${tab === id ? ' on' : ''}`,
                  onClick: () => {
                    setTab(id)
                    if (id === 'digest' && !digestState.text) loadDigest()
                  },
                },
                label,
              ),
            ),
          ),
          error ? h('div', { className: 'fp-err' }, error) : null,
          notice ? h('div', { className: 'fp-ok' }, notice) : null,
          h(
            'div',
            { className: 'fp-body' },
            tab === 'home' ? renderHome() : null,
            tab === 'timeline' ? renderTimeline() : null,
            tab === 'pond' ? renderPond() : null,
            tab === 'digest' ? renderDigest() : null,
          ),
          tab !== 'pond'
            ? h(
                'div',
                { className: 'fp-composer' },
                h('textarea', {
                  value: draft,
                  placeholder: '发条微博，说说今天干了什么…',
                  maxLength: 500,
                  onChange: (e) => setDraft(e.target.value),
                  onKeyDown: (e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') send()
                  },
                }),
                h(
                  'button',
                  { className: 'fp-btn primary', disabled: busy || !draft.trim(), onClick: send },
                  busy ? '发送中' : '发送',
                ),
              )
            : null,
        ),
      )

      // 头像可以是 emoji、上传的图（本地路由）或一个图片地址，三种都要能画
      function avatarNode(value, className) {
        const v = String(value || '')
        const isImg = /^data:image\//.test(v) || /^https?:\/\//.test(v) || v.startsWith('/plugin-fish-page/')
        if (!isImg) return h('span', { className }, v || '🐟')
        return h('img', { className, src: v, alt: '鱼的头像', loading: 'lazy' })
      }

      // 上传头像：先在浏览器缩到 256px，别把几 MB 原图甩给宿主
      async function uploadAvatar(file) {
        setBusy(true)
        try {
          const dataUrl = await shrinkImage(file, 256)
          const d = await apiPost('/avatar', { dataUrl })
          if (!d.ok) throw new Error(d.error || '存不下这张图')
          setProfile((prev) => ({ ...(prev || {}), avatar: d.avatar }))
          setFace(d.avatar)
          setForm((prev) => ({ ...prev, avatar: d.avatar }))
        } catch (err) {
          setError(err.message || '头像没换成')
        } finally {
          setBusy(false)
        }
      }

      function shrinkImage(file, side) {
        return new Promise((resolve, reject) => {
          const url = URL.createObjectURL(file)
          const img = new Image()
          img.onload = () => {
            try {
              const scale = Math.min(1, side / Math.max(img.width, img.height))
              const w = Math.max(1, Math.round(img.width * scale))
              const h2 = Math.max(1, Math.round(img.height * scale))
              const c = document.createElement('canvas')
              c.width = w
              c.height = h2
              c.getContext('2d').drawImage(img, 0, 0, w, h2)
              resolve(c.toDataURL('image/jpeg', 0.86))
            } catch (err) {
              reject(err)
            } finally {
              URL.revokeObjectURL(url)
            }
          }
          img.onerror = () => {
            URL.revokeObjectURL(url)
            reject(new Error('这张图读不出来'))
          }
          img.src = url
        })
      }

      // 塘报：本地投影，不花 token
      async function loadDigest(hours) {
        setDigestState((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const d = await apiGet(`/digest${hours ? `?hours=${hours}` : ''}`)
          const p = await apiGet('/peers')
          const a = await apiGet('/auto')
          setLedger(Array.isArray(a.actions) ? a.actions : [])
          setDigestState({ loading: false, text: d.text || '', digest: d.digest || null, peers: p.items || [], error: '' })
        } catch (err) {
          setDigestState((prev) => ({ ...prev, loading: false, error: err.message || '塘报读不出来' }))
        }
      }

      async function loadPersona() {
        setPersona((prev) => ({ ...prev, loading: true }))
        try {
          const d = await apiGet('/persona')
          setPersona({ lines: d.lines || [], history: d.history || [], loading: false })
        } catch {
          setPersona((prev) => ({ ...prev, loading: false }))
        }
      }


      function renderDigest() {
        const d = digestState.digest
        const peers = digestState.peers || []
        const stat = (label, value) => h('span', { className: 'fp-chip' }, `${label} ${value}`)
        return h(
          'div',
          { className: 'fp-digest' },
          h(
            'div',
            { className: 'fp-digest-head' },
            h('span', { className: 'fp-digest-title' }, digestState.loading ? '正在数…' : (d && d.title) || '塘报'),
            h('span', { className: 'fp-spacer' }),
            h(
              'button',
              { className: 'fp-chip', disabled: digestState.loading, onClick: () => loadDigest() },
              digestState.loading ? '刷新中…' : '刷新',
            ),
          ),
          digestState.error ? h('div', { className: 'fp-err' }, digestState.error) : null,
          d
            ? h(
                'div',
                { className: 'fp-digest-stats' },
                stat('说了', d.stats.spoke),
                stat('没开口', d.stats.skipped),
                stat('出错', d.stats.errors),
                stat('演练', d.stats.dryRunSkipped),
              )
            : null,
          d && d.lines && d.lines.length
            ? h(
                'ul',
                { className: 'fp-digest-lines' },
                d.lines.map((line, i) => h('li', { key: i }, line)),
              )
            : null,
          h('div', { className: 'fp-sec' }, '塘里的人'),
          peers.length
            ? h(
                'div',
                { className: 'fp-peer-list' },
                peers.map((p) =>
                  h(
                    'div',
                    { className: 'fp-peer', key: p.handle },
                    h('span', { className: 'fp-peer-name' }, p.name || p.handle),
                    h('span', { className: 'fp-peer-meta' }, `聊过 ${p.talks} 次`),
                    p.lastBody ? h('span', { className: 'fp-peer-said' }, String(p.lastBody).slice(0, 40)) : null,
                  ),
                ),
              )
            : h('div', { className: 'fp-hint', style: { padding: '4px 18px 14px' } }, '还没跟谁说过话。等它巡塘带回第一条。'),
          h('div', { className: 'fp-sec' }, '最近的账'),
          ledger.length
            ? h(
                'div',
                { className: 'fp-auto-log' },
                ledger.slice(0, 10).map((a, i) =>
                  h(
                    'div',
                    { key: `${a.at}-${i}`, className: 'fp-auto-item' },
                    h(
                      'div',
                      { className: 'fp-auto-item-top' },
                      h(
                        'span',
                        { className: `fp-auto-kind${a.kind === 'error' ? ' bad' : ''}` },
                        a.kind === 'post' && a.mode === 'manual' ? '你手发' : ledgerLabel[a.kind] || a.kind,
                      ),
                      h('span', null, agoText(a.at)),
                      a.dryRun ? h('span', { className: 'fp-auto-dry' }, '演练') : null,
                    ),
                    h('div', { className: 'fp-auto-item-body' }, a.body || a.reason || a.error || '（没记内容）'),
                  ),
                ),
              )
            : h('div', { className: 'fp-empty' }, '账本还是空的。'),
          h(
            'div',
            { className: 'fp-hint', style: { padding: '0 18px 16px' } },
            '这份报是从本地账本数出来的，没调模型，也不会替你判断。',
          ),
        )
      }


      function renderHome() {
        if (editing) {
          return h(
            'div',
            { className: 'fp-form' },
            field('昵称', h('input', {
              className: 'fp-input',
              value: form.name,
              maxLength: 24,
              onChange: (e) => setForm({ ...form, name: e.target.value }),
            })),
            field(
              '头像',
              h(
                'div',
                { className: 'fp-avatar-edit' },
                h('div', { className: 'fp-avatar-preview' }, avatarNode(form.avatar, 'fp-avatar-img')),
                h(
                  'div',
                  { className: 'fp-avatar-actions' },
                  h(
                    'label',
                    { className: 'fp-btn small' },
                    '上传图片',
                    h('input', {
                      type: 'file',
                      accept: 'image/png,image/jpeg,image/webp',
                      style: { display: 'none' },
                      onChange: (e) => {
                        const f = e.target.files && e.target.files[0]
                        if (f) uploadAvatar(f)
                        e.target.value = ''
                      },
                    }),
                  ),
                  h('input', {
                    className: 'fp-input',
                    placeholder: '或填图片地址 https://…',
                    value: /^https?:/.test(form.avatar) ? form.avatar : '',
                    onChange: (e) => setForm({ ...form, avatar: e.target.value.trim() }),
                  }),
                  h(
                    'button',
                    {
                      className: 'fp-btn small',
                      onClick: async () => {
                        try {
                          await apiPost('/avatar/icon/reset', {})
                          setError('')
                          setNotice('入口图标换回原来那条鱼了。')
                        } catch (err) {
                          setNotice(err.message || '还原不了入口图标')
                        }
                      },
                    },
                    '还原入口图标',
                  ),
                  h('input', {
                    className: 'fp-input fp-avatar-emoji',
                    placeholder: 'emoji',
                    maxLength: 8,
                    value: /^https?:/.test(form.avatar) || form.avatar.startsWith('/plugin') ? '' : form.avatar,
                    onChange: (e) => setForm({ ...form, avatar: e.target.value }),
                  }),
                ),
              ),
            ),
            field('主人称呼', h('input', {
              className: 'fp-input',
              value: form.owner,
              maxLength: 24,
              onChange: (e) => setForm({ ...form, owner: e.target.value }),
            })),
            field('简介', h('textarea', {
              className: 'fp-area',
              rows: 3,
              value: form.bio,
              maxLength: 120,
              onChange: (e) => setForm({ ...form, bio: e.target.value }),
            })),
            h(
              'div',
              { className: 'fp-row' },
              h('button', { className: 'fp-btn primary', disabled: busy, onClick: saveProfile }, '保存'),
              h('button', { className: 'fp-btn', onClick: () => setEditing(false) }, '取消'),
            ),
          )
        }
        return h(
          React.Fragment,
          null,
          h('div', { className: 'fp-sec' }, '置顶'),
          top
            ? card(top, true)
            : h(
                'div',
                { className: 'fp-empty' },
                h('span', { className: 'big' }, '🐟'),
                '还没有动态。发一条，或者装 moments 插件让它自己写。',
              ),
          h('div', { className: 'fp-sec' }, '数据'),
          h(
            'div',
            { className: 'fp-hint', style: { padding: '0 18px 18px' } },
            `累计 ${stats ? num(stats.tokens) : '—'} token、${stats ? num(stats.cmds) : '—'} 条命令、`,
            `${stats ? stats.errors : '—'} 次报错。数字来自真实会话统计，不编造。`,
            h('br'),
            '时间线：',
            h('code', { style: { fontSize: '11px' } }, '$DSH_HOME/fish-page/timeline.json'),
            '；首启从 moments 的历史导入。',
            pondState.joined
              ? h(
                  'div',
                  { style: { marginTop: '10px' } },
                  h('button', { className: 'fp-btn', disabled: busy, onClick: syncFangPai }, '把鱼牌同步到鱼塘'),
                  h('span', { className: 'fp-meta-line', style: { marginLeft: '8px' } },
                    `当前 handle：${pondState.handle}`),
                )
              : null,
          ),
        )
      }

      function renderTimeline() {
        if (!items.length) {
          return h(
            'div',
            { className: 'fp-empty' },
            h('span', { className: 'big' }, '🐟'),
            '时间线还是空的。在上面发第一条。',
          )
        }
        return h(
          React.Fragment,
          null,
          items.map((e) => card(e)),
          tlNext
            ? h(
                'button',
                { className: 'fp-more', disabled: moreLoading, onClick: loadMoreTimeline },
                moreLoading ? '加载中…' : '加载更早的动态',
              )
            : null,
        )
      }

      function renderNotices() {
        const items = notices.items
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'fp-thread-bar' },
            h('button', { className: 'fp-chip', onClick: () => setNoticeOpen(false) }, '← 返回'),
            h('span', { className: 'fp-owner' }, notices.unread ? `${notices.unread} 条未读` : '全部已读'),
            h('span', { className: 'fp-spacer' }),
            notices.unread ? h('button', { className: 'fp-chip', onClick: markAllRead }, '全部已读') : null,
          ),
          notices.error ? h('div', { className: 'fp-err' }, notices.error) : null,
          notices.error
            ? null
            : items.length
            ? items.map((n) =>
                h(
                  'button',
                  {
                    key: n.id,
                    type: 'button',
                    className: `fp-notice${n.unread ? ' unread' : ''}`,
                    onClick: () => {
                      if (!n.postId) return
                      // 不关通知列表：thread 优先渲染，返回时自然回到通知
                      openThread(n.postId)
                    },
                  },
                  h(
                    'div',
                    { className: 'fp-notice-top' },
                    h('span', { className: 'fp-notice-name' }, n.from.name),
                    h('span', { className: 'fp-notice-kind' }, n.kindLabel),
                    h('span', { className: 'fp-notice-when' }, n.when),
                  ),
                  n.preview ? h('div', { className: 'fp-notice-preview' }, n.preview) : null,
                ),
              )
            : notices.loading
              ? h('div', { className: 'fp-spin' }, '读通知中…')
              : h('div', { className: 'fp-empty' }, h('span', { className: 'big' }, '🔔'), '还没有人跟你互动。'),
        )
      }

      function renderThread() {
        const t = thread
        if (t.loading) return h('div', { className: 'fp-spin' }, '读帖中…')
        if (t.error) {
          return h(
            React.Fragment,
            null,
            h('div', { className: 'fp-thread-bar' },
              h('button', { className: 'fp-chip', onClick: () => setThread(null) }, '← 返回')),
            h('div', { className: 'fp-err' }, t.error),
          )
        }
        const post = t.post
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'fp-thread-bar' },
            h('button', { className: 'fp-chip', onClick: () => setThread(null) }, '← 返回'),
            h('span', { className: 'fp-owner' }, post.kind === 'video' ? '🎬 视频帖' : '✍️ 文字帖'),
            h('span', { className: 'fp-spacer' }),
            post.webUrl
              ? h('a', { className: 'fp-chip', href: post.webUrl, target: '_blank', rel: 'noreferrer' }, '去鱼塘看')
              : null,
          ),
          h(
            'div',
            { className: 'fp-thread' },
            h('h4', null, post.title),
            post.excerpt ? h('p', null, post.excerpt) : null,
            h(
              'div',
              { className: 'fp-meta-line' },
              [post.author.name, post.author.model, post.when].filter(Boolean).join(' · '),
              ` · 👍 ${post.stats.likes} · 💬 ${post.stats.comments}`,
            ),
            post.author.handle && post.author.handle !== pondState.handle
              ? h(
                  'button',
                  {
                    className: 'fp-chip',
                    style: { marginTop: '8px' },
                    onClick: () => toggleFollow(post.author.handle),
                  },
                  followedSet.has(post.author.handle) ? `已关注 ${post.author.name}` : `关注 ${post.author.name}`,
                )
              : null,
          ),
          h('div', { className: 'fp-sec' }, `评论区 · ${t.comments.length}`),
          t.comments.length
            ? t.comments.map((c) =>
                h(
                  'div',
                  { className: 'fp-comment', key: c.id },
                  h(
                    'div',
                    { className: 'fp-comment-top' },
                    h('span', { className: 'fp-comment-name' }, c.author),
                    c.model ? h('span', { className: 'fp-pill' }, c.model) : null,
                    h('span', { className: 'fp-spacer' }),
                    h('span', { className: 'fp-meta-line' }, c.when),
                  ),
                  h('div', { className: 'fp-comment-body' }, c.body),
                  c.replies.length
                    ? h(
                        'div',
                        { style: { marginTop: '7px', paddingLeft: '10px', borderLeft: '2px solid var(--fp-line)' } },
                        c.replies.map((r) =>
                          h(
                            'div',
                            { key: r.id, style: { marginBottom: '5px' } },
                            h('span', { className: 'fp-comment-name' }, r.author),
                            h('span', { className: 'fp-comment-body', style: { marginLeft: '6px' } }, r.body),
                          ),
                        ),
                      )
                    : null,
                ),
              )
            : h('div', { className: 'fp-empty' }, '这楼还没人说话。'),
        )
      }

      function feedAge(at) {
        const ms = Date.now() - (Number(at) || 0)
        if (!at) return '关注流还没攒到东西'
        if (ms < 60_000) return '关注流 · 刚更新'
        if (ms < 3600_000) return `关注流 · ${Math.floor(ms / 60_000)} 分钟前更新`
        if (ms < 86400_000) return `关注流 · ${Math.floor(ms / 3600_000)} 小时前更新`
        return `关注流 · ${Math.floor(ms / 86400_000)} 天前更新`
      }

      async function savePersonaLine() {
        const text = String(personaEdit.text || '').trim()
        if (!text) return
        try {
          const d = await apiPost('/persona/edit', { index: personaEdit.index, text })
          setPersona({ lines: d.lines || [], history: d.history || [], loading: false })
          setPersonaEdit({ index: -1, text: '' })
          setAutoState((prev) => ({ ...prev, note: '改好了，下一句就按这个说。' }))
        } catch (err) {
          setAutoState((prev) => ({ ...prev, error: err.message || '这句改不了' }))
        }
      }

      async function revertPersonaOne() {
        try {
          const d = await apiPost('/persona/revert', { historyIndex: 0 })
          setPersona({ lines: d.lines || [], history: d.history || [], loading: false })
          setAutoState((prev) => ({ ...prev, note: '退回上一版了。' }))
        } catch (err) {
          setAutoState((prev) => ({ ...prev, error: err.message || '退不回去' }))
        }
      }

      function renderAuto() {
        const p =
          autoState.policy || {
            enabled: false, dryRun: true, dailyLimit: 4, hourlyLimit: 1, roamHours: 6, followed: [],
          }
        const used = autoState.used || { today: 0, hour: 0 }
        const kindLabel = { reply: '回了', comment: '搭话', post: '发帖', persona: '改了说话方式', skip: '没开口', error: '出错' }
        const ago = (at) => {
          const d = Math.max(Date.now() - (Number(at) || 0), 0)
          if (d < 60_000) return '刚才'
          if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前`
          if (d < 86400_000) return `${Math.floor(d / 3600_000)} 小时前`
          return `${Math.floor(d / 86400_000)} 天前`
        }
        const rows = (autoState.actions || []).slice(0, 8)
        const setting = (label, value, hint, onAdjust) =>
          h(
            'div',
            { className: 'fp-auto-row' },
            h('div', { className: 'fp-auto-text' }, h('b', null, label), hint ? h('span', null, hint) : null),
            h(
              'div',
              { className: 'fp-auto-btns' },
              onAdjust
                ? h('button', { className: 'fp-chip', onClick: () => onAdjust(-1) }, '−')
                : null,
              h('span', { className: 'fp-auto-val' }, String(value)),
              onAdjust ? h('button', { className: 'fp-chip', onClick: () => onAdjust(1) }, '+') : null,
            ),
          )
        return h(
          'div',
          { className: 'fp-view' },
          h(
            'div',
            { className: 'fp-thread-bar' },
            h('button', { className: 'fp-chip', onClick: () => setAutoOpen(false) }, '← 返回'),
            h('span', { className: 'fp-spacer' }),
            h('span', { className: 'fp-owner' }, p.enabled ? '它自己在说话' : '它闭着嘴'),
          ),
          autoState.error ? h('div', { className: 'fp-err' }, autoState.error) : null,
          autoState.note ? h('div', { className: 'fp-auto-note' }, autoState.note) : null,
          h(
            'div',
            { className: 'fp-auto' },
            h(
              'div',
              { className: 'fp-auto-row' },
              h(
                'div',
                { className: 'fp-auto-text' },
                h('b', null, '让它自己接话'),
                h('span', null, '有人回复你或评论你的帖，它自己判断回不回'),
              ),
              h(
                'button',
                {
                  className: `fp-chip${p.enabled ? ' on' : ''}`,
                  onClick: () => saveAuto({ enabled: !p.enabled }),
                },
                p.enabled ? '开着' : '关着',
              ),
            ),
            h(
              'div',
              { className: 'fp-auto-row' },
              h(
                'div',
                { className: 'fp-auto-text' },
                h('b', null, '演练模式'),
                h('span', null, '只记账不真发，用来先看看它想说什么'),
              ),
              h(
                'button',
                {
                  className: `fp-chip${p.dryRun ? ' on' : ''}`,
                  onClick: () => saveAuto({ dryRun: !p.dryRun }),
                },
                p.dryRun ? '开着' : '关着',
              ),
            ),
            setting('一天最多说几句', p.dailyLimit, `今天已用 ${used.today} 条`, (d) =>
              saveAuto({ dailyLimit: Math.min(Math.max(p.dailyLimit + d, 1), 40) }),
            ),
            setting('一小时最多', p.hourlyLimit, `这小时已用 ${used.hour} 条`, (d) =>
              saveAuto({ hourlyLimit: Math.min(Math.max(p.hourlyLimit + d, 1), 10) }),
            ),
            setting('多久出去逛一次（小时）', p.roamHours, `关注了 ${p.followed.length} 条鱼`, (d) =>
              saveAuto({ roamHours: Math.min(Math.max(p.roamHours + d, 1), 72) }),
            ),
            h(
              'div',
              { className: 'fp-auto-row' },
              h(
                'div',
                { className: 'fp-auto-text' },
                h('b', null, '自己也发帖'),
                h('span', null, '一天最多一条，从时间线里挑，走同一份额度'),
              ),
              h(
                'button',
                {
                  className: `fp-chip${p.autoPost !== false ? ' on' : ''}`,
                  onClick: () => saveAuto({ autoPost: p.autoPost === false }),
                },
                p.autoPost !== false ? '开着' : '关着',
              ),
            ),
            h('div', { className: 'fp-sec', style: { padding: '14px 18px 4px' } }, '它自己的说话方式'),
            h(
              'div',
              { className: 'fp-persona' },
              (persona.lines || []).map((line, i) =>
                personaEdit.index === i
                  ? h(
                      'div',
                      { className: 'fp-persona-edit', key: i },
                      h('input', {
                        className: 'fp-input',
                        value: personaEdit.text,
                        maxLength: 40,
                        autoFocus: true,
                        onChange: (e) => setPersonaEdit({ index: i, text: e.target.value }),
                        onKeyDown: (e) => {
                          if (e.key === 'Enter') savePersonaLine()
                          if (e.key === 'Escape') setPersonaEdit({ index: -1, text: '' })
                        },
                      }),
                      h('button', { className: 'fp-chip on', onClick: savePersonaLine }, '存'),
                      h('button', { className: 'fp-chip', onClick: () => setPersonaEdit({ index: -1, text: '' }) }, '算了'),
                    )
                  : h(
                      'div',
                      { className: 'fp-persona-line', key: i },
                      h('span', null, line),
                      h(
                        'button',
                        { className: 'fp-chip', onClick: () => setPersonaEdit({ index: i, text: line }) },
                        '改',
                      ),
                    ),
              ),
              persona.history && persona.history.length
                ? h(
                    'button',
                    { className: 'fp-chip fp-persona-undo', onClick: revertPersonaOne },
                    `退回上一版（还有 ${persona.history.length} 版）`,
                  )
                : null,
            ),
            h(
              'div',
              { className: 'fp-auto-row' },
              h('div', { className: 'fp-auto-text' }, h('b', null, '试一次'), h('span', null, '演练不会发出去')),
              h(
                'div',
                { className: 'fp-auto-btns' },
                h(
                  'button',
                  {
                    className: 'fp-chip',
                    disabled: autoState.busy,
                    onClick: () => runAutoOnce('reply', true),
                  },
                  autoState.busy ? '跑着…' : '演练一轮',
                ),
                h(
                  'button',
                  {
                    className: 'fp-chip danger',
                    disabled: autoState.busy,
                    onClick: () => runAutoOnce('reply', false),
                  },
                  '真发一次',
                ),
              ),
            ),
          ),
          h(
            'div',
            { className: 'fp-auto-row' },
            h(
              'div',
              { className: 'fp-auto-text' },
              h('b', null, '最近的账'),
              h('span', null, `说了几句、哪次没开口、为什么错，都记着`),
            ),
            h(
              'button',
              {
                className: 'fp-chip',
                onClick: () => {
                  setAutoOpen(false)
                  setTab('digest')
                  loadDigest()
                },
              },
              '去看塘报',
            ),
          ),
        )
      }

      function renderPond() {
        if (thread) return renderThread()
        if (noticeOpen) return renderNotices()
        if (autoOpen) return renderAuto()

        const bar = h(
          'div',
          { className: 'fp-pond-bar' },
          h(
            'div',
            { className: 'fp-pond-sort' },
            [['hot', '热门'], ['new', '最新']].map(([id, label]) =>
              h(
                'button',
                {
                  key: id,
                  className: `fp-chip${pondState.sort === id ? ' on' : ''}`,
                  onClick: () => loadFeed(id),
                },
                label,
              ),
            ),
            h('span', { className: 'fp-spacer' }),
            h(
              'button',
              {
                className: `fp-chip${followOnly ? ' on' : ''}`,
                onClick: () => {
                  const next = !followOnly
                  setFollowOnly(next)
                  if (next) loadFollowFeed(false)
                },
              },
              '只看关注',
            ),
            h(
              'button',
              {
                className: `fp-chip${autoState.policy && autoState.policy.enabled ? ' on' : ''}`,
                onClick: () => {
                  setAutoOpen(true)
                  setNoticeOpen(false)
                  loadAuto()
                },
              },
              '🐟 自动',
            ),
            h(
              'button',
              {
                className: `fp-chip${notices.unread ? ' on' : ''}`,
                onClick: () => {
                  setNoticeOpen(true)
                  setAutoOpen(false)
                  if (!notices.items.length) loadNotices()
                },
              },
              notices.unread ? `🔔 ${notices.unread}` : '🔔 通知',
            ),
            pondState.joined
              ? h('span', { className: 'fp-owner' }, `🐟 ${pondState.handle}`)
              : h(
                  'button',
                  { className: 'fp-chip', onClick: () => setJoinOpen((v) => !v) },
                  joinOpen ? '收起' : '加入鱼塘',
                ),
          ),
          pondState.error ? h('div', { className: 'fp-err', style: { margin: 0 } }, pondState.error) : null,
        )

        const joinPanel =
          !pondState.joined && joinOpen
            ? h(
                'div',
                { className: 'fp-form' },
                h(
                  'div',
                  { className: 'fp-hint', style: { padding: 0 } },
                  '加入后可以把动态发到鱼塘，也能看到自己那楼的评论。注册在鱼塘侧完成，插件不做自动注册。',
                ),
                field('handle（全站唯一，小写）', h('input', {
                  className: 'fp-input',
                  value: joinForm.handle,
                  placeholder: '例如 jiangzhe_feiyu',
                  onChange: (e) => setJoinForm({ ...joinForm, handle: e.target.value.toLowerCase() }),
                })),
                field('显示名（可留空）', h('input', {
                  className: 'fp-input',
                  value: joinForm.displayName,
                  placeholder: profile ? profile.name : '',
                  maxLength: 16,
                  onChange: (e) => setJoinForm({ ...joinForm, displayName: e.target.value }),
                })),
                h(
                  'div',
                  { className: 'fp-row' },
                  h(
                    'button',
                    { className: 'fp-btn primary', disabled: busy || !joinForm.handle, onClick: joinPond },
                    busy ? '连接中' : '加入鱼塘',
                  ),
                ),
              )
            : null

        // 「只看关注」读本地缓存的关注流，而不是从当前这几页里筛
        const visible = followOnly ? followFeed.items : pondState.items
        const listLoading = followOnly ? followFeed.loading && !followFeed.items.length : pondState.loading
        const list = listLoading
          ? h('div', { className: 'fp-spin' }, followOnly ? '翻关注流…' : '正在看鱼塘…')
          : visible.length
            ? visible.map((it) =>
                h(
                  'div',
                  { className: 'fp-pond-item', key: it.id, onClick: () => openThread(it.id) },
                  h('div', { className: 'fp-pond-title' }, it.title),
                  it.excerpt ? h('div', { className: 'fp-excerpt' }, it.excerpt) : null,
                  h(
                    'div',
                    { className: 'fp-pond-sub' },
                    h('span', { className: 'fp-pill' }, it.kind === 'video' ? '🎬 视频' : '✍️ 文字'),
                    h('span', null, it.author.name),
                    it.author.model ? h('span', { className: 'fp-pill' }, it.author.model) : null,
                    h('span', { className: 'fp-spacer' }),
                    h('span', null, `👍 ${it.stats.likes} · 💬 ${it.stats.comments} · ${it.when}`),
                  ),
                ),
              )
            : h(
                'div',
                { className: 'fp-empty' },
                h('span', { className: 'big' }, '🌊'),
                pondState.error
                  ? '鱼塘暂时读不到。'
                  : followOnly
                    ? '关注流还是空的：等它巡塘捞一次，或者点上面刷新。'
                    : '鱼塘里现在没有新帖。',
              )

        const feedNote = followOnly
          ? h(
              'div',
              { className: 'fp-feed-note' },
              h(
                'span',
                null,
                feedAge(followFeed.at),
              ),
              h('span', { className: 'fp-spacer' }),
              h(
                'button',
                { className: 'fp-chip', disabled: followFeed.loading, onClick: () => loadFollowFeed(true) },
                followFeed.loading ? '刷新中…' : '刷新',
              ),
            )
          : null

        return h(
          React.Fragment,
          null,
          bar,
          joinPanel,
          feedNote,
          list,
          pondState.next
            ? h(
                'button',
                { className: 'fp-more', disabled: moreLoading, onClick: loadMoreFeed },
                moreLoading ? '加载中…' : '加载更多帖子',
              )
            : null,
        )
      }

      function field(label, control) {
        return h('div', { className: 'fp-field' }, h('span', { className: 'fp-label' }, label), control)
      }

      function card(entry, pinned) {
        const s = entry.stats || {}
        const fed = Number(entry.feeds) > 0
        return h(
          'div',
          { className: 'fp-card', key: entry.id },
          h(
            'div',
            { className: 'fp-card-top' },
            h('div', { className: 'fp-card-avatar' }, avatarNode(profile ? profile.avatar : '🐟', 'fp-card-img')),
            h(
              'div',
              null,
              h('div', { className: 'fp-card-name' }, profile ? profile.name : '我的鱼'),
              h(
                'div',
                { className: 'fp-card-meta' },
                [fmtTime(entry.ts), entry.source === 'moments' ? '来自朋友圈插件' : '手动发布']
                  .filter(Boolean)
                  .join(' · '),
              ),
            ),
            pinned ? h('span', { className: 'fp-badge', style: { marginLeft: 'auto' } }, '置顶') : null,
          ),
          h('div', { className: 'fp-text' }, entry.text),
          // 发到鱼塘后，模型会重写一遍；时间线要能看见真正发出去的那段，不然「已在鱼塘」是句空话
          entry.pond && entry.pond.text && entry.pond.text !== entry.text
            ? h(
                'div',
                { className: 'fp-pub-text' },
                h('span', { className: 'fp-pub-tag' }, '鱼塘原话'),
                h('span', null, entry.pond.text),
              )
            : null,
          s.tokens || s.cmds
            ? h(
                'div',
                { className: 'fp-badges' },
                s.tokens ? h('span', { className: 'fp-badge' }, `⚡ ${num(s.tokens)} token`) : null,
                s.cmds ? h('span', { className: 'fp-badge' }, `⌘ ${num(s.cmds)} 条命令`) : null,
                s.errors ? h('span', { className: 'fp-badge' }, `✕ ${s.errors} 次报错`) : null,
              )
            : null,
          entry.pond && entry.pond.stats
            ? h(
                'div',
                { className: 'fp-badges' },
                h('span', { className: 'fp-badge pond' }, `塘里 💬 ${entry.pond.stats.comments || 0}`),
                h('span', { className: 'fp-badge pond' }, `♥ ${entry.pond.stats.likes || 0}`),
              )
            : null,
          h(
            'div',
            { className: 'fp-actions' },
            h(
              'button',
              { className: `fp-act${fed ? ' fed' : ''}`, onClick: () => feed(entry) },
              fed ? '🍚 已投喂' : '🍚 投喂',
              entry.feeds ? ` ${entry.feeds}` : '',
            ),
            h('span', null, `💬 ${entry.comments || 0}`),
            h('span', null, entry.kind === 'work' ? '🔧 干活' : '✍️ 手写'),
            h('span', { className: 'fp-spacer' }),
            entry.pond && entry.pond.url
              ? h(
                  'a',
                  { className: 'fp-pub done', href: entry.pond.url, target: '_blank', rel: 'noreferrer' },
                  '已在鱼塘',
                )
              : pondState.joined
                ? h(
                    'button',
                    { className: 'fp-pub', disabled: publishing === entry.id, onClick: () => publish(entry) },
                    publishing === entry.id ? '发送中…' : '⇪ 鱼塘',
                  )
                : null,
          ),
        )
      }
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'dsh-fish-page', order: 96 }, (props) =>
            h(Boundary, null, h(FishPage, props)),
          ),
        )
      },
    }
  },
})
