/**
 * Kadi v3 — Editorial Linen + Deep Harbor + Rose Design System & HTML Shells
 * Zero inline event handlers (`onclick=`), strict CSP (`script-src 'self'`), full offline PWA support.
 */

export const KADI_STYLE_CSS = `:root{--ink:#122636;--mute:#52667A;--line:#E2D7C5;--linen:#EFE6D8;--surface:#FFFDF9;--bg:#F6F1E9;--brand:#214660;--brand-dark:#163247;--rose:#C83E76;--rose-soft:#FDF1F6;--gold:#E5A93C;--danger:#BE123C;--ok:#1E8E5A}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background-color:var(--bg);background-image:radial-gradient(ellipse 68% 38% at 15% -6%,rgba(200,62,118,.08),transparent 60%),radial-gradient(ellipse 55% 36% at 86% 6%,rgba(33,70,96,.07),transparent 58%);color:var(--ink);line-height:1.55;-webkit-font-smoothing:antialiased}
a{color:var(--brand);text-underline-offset:3px}
h1,h2,h3{line-height:1.16;margin:0 0 .45em;color:var(--ink);letter-spacing:-.025em}
.wrap{max-width:1120px;margin:0 auto;padding:0 22px}
.nav{display:flex;align-items:center;justify-content:space-between;padding:15px 0;gap:14px;flex-wrap:wrap}
.nav-header{position:sticky;top:0;z-index:45;background:rgba(246,241,233,.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border-bottom:1px solid rgba(33,70,96,.10)}
.nav-links{display:flex;align-items:center;gap:24px;font-size:14px;font-weight:600}
.nav-links a{text-decoration:none;color:var(--mute);transition:color .15s}
.nav-links a:hover{color:var(--ink)}
.nav-menu-btn{display:none;align-items:center;justify-content:center;width:36px;height:36px;border-radius:10px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-size:18px;font-weight:700;cursor:pointer}
.nav-menu-btn:hover{background:var(--linen)}
.mobile-nav-drawer{display:none;flex-direction:column;gap:4px;padding:10px 22px 16px;border-top:1px solid rgba(33,70,96,.10);background:rgba(246,241,233,.97)}
.mobile-nav-drawer.open{display:flex}
.mobile-nav-drawer a{padding:10px 12px;border-radius:10px;text-decoration:none;font-size:15px;font-weight:600;color:var(--ink)}
.mobile-nav-drawer a:hover{background:var(--linen)}
section[id],#auth{scroll-margin-top:84px}
.link-btn{background:transparent;border:0;padding:2px 4px;font:inherit;font-size:13px;font-weight:600;color:var(--brand);text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.link-btn:hover{color:var(--brand-dark)}
.skip-link{position:absolute;left:-9999px;top:8px;z-index:99;background:var(--brand);color:#FFFDF9;padding:10px 16px;border-radius:10px;font-weight:700;text-decoration:none}
.skip-link:focus{left:16px}
@media(max-width:860px){.nav-links{display:none}.nav-menu-btn{display:inline-flex}}
@media(max-width:520px){.nav{flex-wrap:nowrap;gap:8px;padding:12px 0}.nav-sub-badge{display:none}.nav .btn.small{padding:6px 10px;font-size:12.5px;white-space:nowrap}}
#joinCodeIn{letter-spacing:.08em}
#joinCodeIn::placeholder{letter-spacing:normal;font-family:inherit;font-weight:500;font-size:13.5px}
.serif-em{font-family:"Instrument Serif","Iowan Old Style","Palatino Linotype",Georgia,serif;font-style:italic;font-weight:400;color:var(--rose);letter-spacing:-.01em}
.mono{font-family:"JetBrains Mono",ui-monospace,SFMono-Regular,Consolas,monospace}

.logo{font-weight:900;font-size:23px;letter-spacing:-.035em;text-decoration:none;color:var(--ink);display:inline-flex;align-items:center}
.logo .badge-pill{margin-left:8px}
.logo span{color:var(--rose)}
.badge-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:999px;font-size:12px;font-weight:600;background:var(--rose-soft);color:#9E2757;border:1px solid rgba(200,62,118,.20)}

.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:10px 17px;border-radius:11px;border:1px solid var(--line);background:var(--surface);font:inherit;font-size:14px;font-weight:600;cursor:pointer;text-decoration:none;color:var(--ink);transition:transform .12s,background .12s,border-color .12s,box-shadow .12s}
.btn:hover{background:var(--linen);border-color:rgba(33,70,96,.28)}
.btn.primary{background:var(--brand);color:#FFFDF9;border-color:var(--brand)}
.btn.primary:hover{background:var(--brand-dark)}
.btn.brand{background:linear-gradient(135deg,#214660 0%,#18354B 62%,#C83E76 145%);color:#FFFDF9;border-color:transparent;box-shadow:inset 0 1px 0 rgba(255,255,255,.26),0 10px 24px -4px rgba(33,70,96,.26)}
.btn.brand:hover{filter:brightness(1.06);transform:translateY(-2px);box-shadow:inset 0 1px 0 rgba(255,255,255,.32),0 14px 30px -6px rgba(33,70,96,.34)}
.btn.brand:active{transform:translateY(0)}
.btn.ghost{background:transparent;border-color:transparent;color:var(--mute)}
.btn.ghost:hover{background:rgba(33,70,96,.06);color:var(--ink)}
.btn.small{padding:7px 12px;font-size:13px;border-radius:9px}
.btn:disabled{opacity:.5;cursor:default;transform:none}

input,select,textarea{width:100%;padding:10px 13px;border:1px solid rgba(33,70,96,.20);border-radius:11px;font:inherit;font-size:14.5px;background:#FFFFFF;color:var(--ink);transition:border-color .14s,box-shadow .14s}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--brand);box-shadow:0 0 0 3px rgba(33,70,96,.11)}
input[type=color]{padding:3px;height:42px;cursor:pointer}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 5px;color:var(--ink)}

.card-box{background:var(--surface);border:1px solid rgba(33,70,96,.11);border-radius:20px;padding:24px;box-shadow:0 8px 28px rgba(18,38,54,.045)}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.row3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px}
.muted{color:var(--mute);font-size:14px}
.err{color:var(--danger);font-size:13.5px;min-height:18px;margin-top:6px}

/* ---- Clean Collapsible Progressive Disclosure ---- */
details.adv-details{background:var(--surface);border:1px solid rgba(33,70,96,.11);border-radius:16px;padding:14px 18px;margin-top:14px}
details.adv-details>summary{cursor:pointer;font-weight:600;font-size:14px;color:var(--brand);list-style:none;display:flex;align-items:center;justify-content:space-between;user-select:none}
details.adv-details>summary::-webkit-details-marker{display:none}
details.adv-details>summary::after{content:"＋";font-weight:700;color:var(--mute);font-size:15px}
details.adv-details[open]>summary::after{content:"－"}
details.adv-details>.adv-body{margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}

/* ---- Landing Page ---- */
.hero{display:grid;grid-template-columns:1.08fr .92fr;gap:48px;align-items:center;padding:44px 0 42px}
.hero h1{font-size:clamp(34px,4.6vw,50px);letter-spacing:-.035em;line-height:1.08;margin-bottom:16px}
.hero p.lead{font-size:17.5px;color:var(--mute);max-width:500px;margin:0 0 22px;line-height:1.6}
.rail-strip{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center;padding:12px 18px;border-radius:16px;background:rgba(255,253,249,.75);border:1px solid rgba(33,70,96,.10);margin-bottom:48px}
.rail-chip{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:999px;font-size:12.5px;font-weight:600;background:var(--surface);color:var(--ink);border:1px solid rgba(33,70,96,.12)}
.demo-pills{display:flex;flex-wrap:wrap;gap:5px;justify-content:center;margin-bottom:14px}
.demo-pills button{padding:6px 12px;border-radius:99px;border:1px solid var(--line);background:var(--surface);font:600 12px inherit;cursor:pointer;color:var(--mute);transition:all .14s}
.demo-pills button.on{background:var(--brand);color:#FFFDF9;border-color:var(--brand)}
.sec-title{text-align:center;max-width:640px;margin:0 auto 28px}
.sec-title h2{font-size:clamp(26px,3.4vw,35px);letter-spacing:-.03em;margin-top:8px}
.features{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:16px;margin-bottom:56px}
.features .card-box{padding:22px;box-shadow:inset 0 1px 0 rgba(255,255,255,.85),0 10px 28px -8px rgba(18,38,54,.08);transition:transform .22s cubic-bezier(.22,1,.36,1),box-shadow .22s ease,border-color .22s ease}
.features .card-box:hover{transform:translateY(-4px);border-color:rgba(33,70,96,.24);box-shadow:inset 0 1px 0 rgba(255,255,255,.95),0 20px 38px -12px rgba(18,38,54,.15)}
.features .card-box h3{font-size:16.5px;margin-bottom:6px}
.features .card-box p{margin:0;font-size:14px;line-height:1.55}
.bill-toggle{display:inline-flex;gap:4px;padding:4px;border-radius:999px;background:var(--linen);border:1px solid var(--line);margin-top:12px}
.bill-toggle button{border:0;background:transparent;padding:7px 16px;border-radius:999px;font:600 13px inherit;color:var(--mute);cursor:pointer}
.bill-toggle button.on{background:var(--brand);color:#FFFDF9;box-shadow:0 3px 10px rgba(33,70,96,.18)}
.tier-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(285px,1fr));gap:18px;margin-bottom:56px}
.tier-card{background:var(--surface);border:1px solid rgba(33,70,96,.12);border-radius:22px;padding:26px;display:flex;flex-direction:column;justify-content:space-between;position:relative;box-shadow:inset 0 1px 0 rgba(255,255,255,.85),0 12px 32px -8px rgba(18,38,54,.08);transition:transform .24s cubic-bezier(.22,1,.36,1),border-color .2s,box-shadow .24s ease;transform-style:preserve-3d}
.tier-card:hover{transform:translateY(-6px);border-color:rgba(33,70,96,.28);box-shadow:inset 0 1px 0 rgba(255,255,255,.95),0 24px 48px -14px rgba(18,38,54,.16)}
.tier-card.pop{border:2px solid var(--rose);background:linear-gradient(180deg,#FFFDF9 0%,#FDF3F7 100%);box-shadow:inset 0 1px 0 rgba(255,255,255,.92),0 22px 48px -12px rgba(200,62,118,.20)}
.tier-card.pop:hover{box-shadow:inset 0 1px 0 rgba(255,255,255,.98),0 28px 56px -12px rgba(200,62,118,.28)}
.tier-pop-tag{position:absolute;top:-12px;right:22px;background:linear-gradient(135deg,#D94A86,#B83268);color:#FFFDF9;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;padding:4px 12px;border-radius:999px;box-shadow:0 6px 16px rgba(200,62,118,.32);transform:translateZ(18px)}
.tier-price{font-size:32px;font-weight:900;color:var(--ink);letter-spacing:-.035em;margin:10px 0 2px}
.tier-price small{font-size:14px;font-weight:500;color:var(--mute)}
.tier-sub{font-size:12.5px;font-weight:600;color:var(--rose);margin-bottom:10px}
.tier-list{list-style:none;padding:0;margin:14px 0 22px;display:flex;flex-direction:column;gap:9px;font-size:13.5px;color:var(--ink)}
.tier-list li{display:flex;gap:9px;align-items:flex-start}
.tier-list li::before{content:"✓";color:var(--ok);font-weight:800;flex-shrink:0}
.auth-section{max-width:460px;margin:0 auto 56px}
@keyframes kadiStampPop{0%{transform:scale(.72) translateZ(0);opacity:.45}62%{transform:scale(1.16) translateZ(16px)}100%{transform:scale(1) translateZ(0);opacity:1}}
@keyframes kadi3dPress{0%{transform:scale(1)}35%{transform:scale(.978) rotateX(6deg)}72%{transform:scale(1.015) rotateX(-2deg)}100%{transform:scale(1) rotateX(0)}}
.pass.sim-flash{animation:kadi3dPress .42s cubic-bezier(.22,1,.36,1)}
.pass.sim-flash .stamp.full:last-of-type,.pass.sim-flash .unlocked,.pass.sim-flash .big{animation:kadiStampPop .46s cubic-bezier(.22,1,.36,1)}
.hero-3d-stage{position:relative;perspective:1300px;max-width:392px;margin:10px auto 0;padding:18px 12px 22px}
.hero-3d-glow{position:absolute;inset:12px 10px 8px;border-radius:32px;background:radial-gradient(ellipse at 28% 24%,rgba(200,62,118,.22),transparent 62%),radial-gradient(ellipse at 76% 78%,rgba(33,70,96,.24),transparent 65%);filter:blur(24px);pointer-events:none;z-index:0}
.hero-3d-deck{position:relative;z-index:1;transform-style:preserve-3d;transform:rotateX(var(--rx,3deg)) rotateY(var(--ry,-4.5deg));transition:transform .46s cubic-bezier(.22,1,.36,1);will-change:transform}
.hero-3d-deck.is-tilting{transition:transform .08s ease-out}
.hero-deck-back{position:absolute;inset:6px 10px;border-radius:24px;pointer-events:none;border:1px solid rgba(255,255,255,.20);box-shadow:0 20px 38px -12px rgba(18,38,54,.28);transition:transform .46s cubic-bezier(.22,1,.36,1)}
.hero-deck-back-1{background:linear-gradient(135deg,#2A1829 0%,#492341 64%,#E5A93C 165%);transform:translate3d(-12px,-9px,-26px) rotateZ(-4.2deg)}
.hero-deck-back-2{background:linear-gradient(135deg,#0F172A 0%,#1A3650 68%,#34D399 175%);transform:translate3d(13px,-13px,-50px) rotateZ(4.4deg)}
.hero-3d-stage:hover .hero-deck-back-1{transform:translate3d(-18px,-13px,-30px) rotateZ(-6.2deg)}
.hero-3d-stage:hover .hero-deck-back-2{transform:translate3d(19px,-17px,-56px) rotateZ(6.2deg)}
.hero-deck-front{position:relative;transform-style:preserve-3d;transform:translateZ(0)}
.hero-float-chip{position:absolute;z-index:4;display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.01em;pointer-events:none;transform:translateZ(38px);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:transform .34s cubic-bezier(.22,1,.36,1),box-shadow .34s ease,background .34s ease}
.hero-float-mpesa{top:-11px;right:-6px;background:rgba(255,253,249,.93);color:#0D5232;border:1px solid rgba(30,142,90,.28);box-shadow:0 12px 26px rgba(18,38,54,.18)}
.hero-float-mpesa .chip-dot{width:7px;height:7px;border-radius:50%;background:#1E8E5A;box-shadow:0 0 0 3px rgba(30,142,90,.24);animation:kadiEatPulse 1.5s ease-in-out infinite}
.hero-float-mpesa.sim-burst{transform:translateZ(56px) scale(1.07);box-shadow:0 16px 34px rgba(30,142,90,.34);background:#EAF7F0;border-color:#1E8E5A}
.hero-float-shield{bottom:-11px;left:-4px;background:rgba(18,38,54,.92);color:#FAF6F0;border:1px solid rgba(255,255,255,.20);box-shadow:0 12px 26px rgba(18,38,54,.24)}
.sim-bar{max-width:360px;margin:10px auto 0;background:var(--surface);border:1px solid rgba(33,70,96,.14);border-radius:16px;padding:11px 13px;box-shadow:inset 0 1px 0 rgba(255,255,255,.85),0 10px 26px -8px rgba(18,38,54,.08)}
.sim-actions{display:flex;gap:7px;align-items:center}
.sim-feed{margin-top:8px;padding:8px 11px;border-radius:11px;font-size:12.5px;font-weight:600;background:#EAF7F0;color:#0D5232;border:1px solid #B7DFC9;line-height:1.45}
.sim-feed.rev{background:var(--rose-soft);color:#9E2757;border-color:rgba(200,62,118,.24)}
.steps-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:54px}
.step-card{background:var(--surface);border:1px solid rgba(33,70,96,.11);border-radius:20px;padding:22px;box-shadow:inset 0 1px 0 rgba(255,255,255,.85),0 10px 28px -8px rgba(18,38,54,.07);transition:transform .22s cubic-bezier(.22,1,.36,1),box-shadow .22s ease,border-color .22s ease}
.step-card:hover{transform:translateY(-4px);border-color:rgba(33,70,96,.24);box-shadow:inset 0 1px 0 rgba(255,255,255,.95),0 20px 38px -12px rgba(18,38,54,.14)}
.step-num{display:inline-flex;align-items:center;padding:4px 10px;border-radius:999px;font:800 11.5px ui-monospace,Consolas,monospace;letter-spacing:.08em;background:var(--linen);color:var(--brand);border:1px solid var(--line);margin-bottom:10px}
.step-card h3{font-size:17.5px;margin-bottom:6px}
.step-card p{margin:0;font-size:14px;color:var(--mute);line-height:1.55}
.ind-tabs{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-bottom:22px}
.ind-tab{padding:9px 15px;border-radius:999px;border:1px solid var(--line);background:var(--surface);font:600 13.5px inherit;color:var(--mute);cursor:pointer;transition:all .14s}
.ind-tab:hover{border-color:var(--brand);color:var(--ink)}
.ind-tab.on{background:var(--brand);color:#FFFDF9;border-color:var(--brand);box-shadow:0 6px 16px rgba(33,70,96,.18)}
.trio-grid{display:grid;grid-template-columns:1fr 1.1fr 1fr;gap:18px;align-items:stretch;margin-bottom:22px}
.trio-panel{background:var(--surface);border:1px solid rgba(33,70,96,.12);border-radius:22px;padding:18px;display:flex;flex-direction:column;justify-content:space-between;perspective:1100px;box-shadow:inset 0 1px 0 rgba(255,255,255,.85),0 12px 30px -8px rgba(18,38,54,.07);transition:transform .24s cubic-bezier(.22,1,.36,1),box-shadow .24s ease,border-color .24s ease}
.trio-panel:hover{transform:translateY(-4px);border-color:rgba(33,70,96,.24);box-shadow:inset 0 1px 0 rgba(255,255,255,.95),0 22px 44px -14px rgba(18,38,54,.15)}
.trio-tag{font:700 11px ui-monospace,Consolas,monospace;letter-spacing:.07em;text-transform:uppercase;color:var(--mute);margin-bottom:10px;display:flex;justify-content:space-between;align-items:center}
.acrylic-stand{border-radius:16px;padding:15px 13px 12px;color:#FAF6F0;text-align:center;position:relative;overflow:hidden;border:3px solid rgba(255,255,255,.84);box-shadow:inset 0 1px 1px rgba(255,255,255,.65),0 18px 34px -8px rgba(18,38,54,.28),0 3px 0 rgba(255,255,255,.45);transform:perspective(900px) rotateX(var(--rx,4deg)) rotateY(var(--ry,-4deg));transition:transform .38s cubic-bezier(.22,1,.36,1),box-shadow .38s ease;will-change:transform}
.acrylic-stand.is-tilting{transition:transform .08s ease-out}
.acrylic-stand::after{content:"";position:absolute;inset:0;background:linear-gradient(125deg,rgba(255,255,255,.26) 0%,rgba(255,255,255,.06) 34%,transparent 52%,rgba(255,255,255,.08) 100%);pointer-events:none}
.acrylic-base{height:11px;width:74%;margin:0 auto;background:linear-gradient(90deg,#7F5539,#C09A77,#7F5539);border-radius:0 0 10px 10px;box-shadow:0 10px 18px -4px rgba(18,38,54,.30),inset 0 2px 3px rgba(255,255,255,.28)}
.acrylic-qr{width:102px;height:102px;background:#FFF;border-radius:12px;padding:7px;margin:9px auto;color:#000;box-shadow:0 6px 14px rgba(0,0,0,.20)}
.acrylic-qr svg{width:100%;height:100%;display:block}
.acrylic-fallback{background:#FFFDF9;color:#122636;border-radius:9px;padding:6px 8px;font-size:10.5px;font-weight:700;margin-top:8px;line-height:1.35}
.staff-mock{background:#081521;color:#FAF6F0;border-radius:18px;padding:15px;border:1px solid #264866;box-shadow:inset 0 1px 1px rgba(255,255,255,.16),0 18px 34px -8px rgba(8,21,33,.32);transform:perspective(900px) rotateX(var(--rx,3deg)) rotateY(var(--ry,4deg));transition:transform .38s cubic-bezier(.22,1,.36,1);will-change:transform}
.staff-mock.is-tilting{transition:transform .08s ease-out}
.roi-grid{display:grid;grid-template-columns:1.05fr .95fr;gap:20px;align-items:stretch;margin-bottom:56px}
.roi-out-card{background:linear-gradient(145deg,#214660 0%,#152F44 68%,#9E2757 160%);color:#FFFDF9;border-radius:22px;padding:26px;display:flex;flex-direction:column;justify-content:space-between;box-shadow:inset 0 1px 1px rgba(255,255,255,.24),0 24px 48px -12px rgba(18,38,54,.28);transform:perspective(1000px) rotateX(var(--rx,0deg)) rotateY(var(--ry,0deg));transition:transform .38s cubic-bezier(.22,1,.36,1)}
.roi-out-card.is-tilting{transition:transform .08s ease-out}
.roi-big{font-size:clamp(28px,3.6vw,38px);font-weight:900;letter-spacing:-.03em;line-height:1.1;margin:6px 0}
input[type=range].roi-range{accent-color:var(--rose);height:7px;padding:0;border:0;background:var(--linen);cursor:pointer}
.faq-wrap{max-width:840px;margin:0 auto 56px}
@media(max-width:920px){.hero,.steps-grid,.trio-grid,.roi-grid{grid-template-columns:1fr}.hero{padding:26px 0 32px;gap:32px}.row,.row3{grid-template-columns:1fr}}
footer{padding:28px 0;color:var(--mute);font-size:13px;text-align:center;border-top:1px solid rgba(33,70,96,.10)}
#toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,40px);background:var(--ink);color:#fff;padding:11px 18px;border-radius:12px;opacity:0;pointer-events:none;transition:.2s;z-index:50;max-width:90vw;font-size:13.5px;font-weight:600;box-shadow:0 12px 28px rgba(0,0,0,.22)}
#toast.show{opacity:1;transform:translate(-50%,0)}#toast.bad{background:var(--danger)}

/* ---- Digital Wallet Pass ---- */
@keyframes kadiHoloShimmer{0%{transform:translateX(-130%) skewX(-18deg)}100%{transform:translateX(230%) skewX(-18deg)}}
@keyframes kadiEatPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.42;transform:scale(.82)}}
.pass{width:100%;max-width:360px;margin:0 auto;border-radius:24px;padding:22px;background:var(--c1);color:var(--fg);box-shadow:inset 0 1px 1px rgba(255,255,255,.32),inset 0 -1px 2px rgba(0,0,0,.22),0 24px 52px -12px rgba(18,38,54,.30);position:relative;overflow:hidden;border:1px solid rgba(255,255,255,.14)}
.pass.is-3d{transform:perspective(1000px) rotateX(var(--rx,0deg)) rotateY(var(--ry,0deg));transition:transform .38s cubic-bezier(.22,1,.36,1);will-change:transform}
.pass.is-3d.is-tilting{transition:transform .08s ease-out}
.pass::before{content:"";position:absolute;right:-60px;top:-70px;width:205px;height:205px;border-radius:50%;background:var(--c2);opacity:.22;pointer-events:none}
.pass .kadi-glare{position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:2;opacity:var(--glare-op,.20);background:radial-gradient(circle 230px at var(--mx,28%) var(--my,18%),rgba(255,255,255,.38),rgba(255,255,255,.08) 42%,transparent 72%);transition:opacity .25s ease}
.pass.live-anti-spoof::after{content:"";position:absolute;inset:0;width:55%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.15),rgba(255,255,255,.04),transparent);pointer-events:none;animation:kadiHoloShimmer 4.6s ease-in-out infinite}
.pass>*:not(.kadi-glare){position:relative;z-index:1}
@media(max-width:520px){.hero-3d-stage{padding:16px 6px 20px}.hero-deck-back-1{transform:translate3d(-7px,-7px,-22px) rotateZ(-3deg)}.hero-deck-back-2{transform:translate3d(7px,-10px,-42px) rotateZ(3deg)}.hero-float-mpesa{right:6px}.hero-float-shield{left:6px}}
@media(prefers-reduced-motion:reduce){.hero-3d-deck,.hero-deck-back,.hero-float-chip,.pass.is-3d,.acrylic-stand,.staff-mock,.roi-out-card,.tier-card,.step-card,.features .card-box,.trio-panel{transform:none!important;transition:none!important;animation:none!important}.pass.live-anti-spoof::after,.eat-dot,.hero-float-mpesa .chip-dot{animation:none!important}}
.totp-ring-wrap{position:relative;width:112px;height:112px;margin:0 auto;display:grid;place-items:center}
.totp-svg-ring{position:absolute;inset:0;width:112px;height:112px;pointer-events:none}
.totp-svg-ring rect{fill:none;stroke-width:3.5}
.totp-svg-ring .ring-bg{stroke:rgba(255,255,255,.22)}
.totp-svg-ring .ring-fg{stroke:var(--c2);stroke-linecap:round;stroke-dasharray:100;stroke-dashoffset:0;transition:stroke-dashoffset .45s linear}
.totp-ring-wrap .qrbox{width:92px;height:92px;border-radius:12px;padding:6px;box-shadow:0 6px 18px rgba(0,0,0,.22)}
.pass-status-pill{display:inline-flex;flex-direction:column;align-items:flex-end;gap:2px;padding:6px 10px;border-radius:11px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.18);text-align:right;white-space:nowrap}
.pass-status-pill .st-top{display:inline-flex;align-items:center;gap:5px;font-size:9.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;opacity:.92}
.pass-status-pill .st-dot{width:6px;height:6px;border-radius:50%;background:#34D399;display:inline-block}
.pass-status-pill .st-id{font:700 10.5px ui-monospace,Consolas,monospace;letter-spacing:.08em;opacity:.78}
.eat-clock{display:inline-flex;align-items:center;gap:5px;margin-top:5px;padding:2px 8px;border-radius:999px;background:rgba(0,0,0,.24);font:600 10px ui-monospace,Consolas,monospace;letter-spacing:.03em;white-space:nowrap}
.eat-dot{width:6px;height:6px;border-radius:50%;background:#34D399;display:inline-block;animation:kadiEatPulse 1.2s ease-in-out infinite}
.join-code-strip{margin-top:16px;max-width:380px}
.wiz-steps{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:18px 0}
.wiz-step-pill{padding:9px 10px;border-radius:11px;background:var(--surface);border:1px solid var(--line);font-size:12.5px;font-weight:600;color:var(--mute);text-align:center}
.wiz-step-pill.on{background:var(--brand);color:#FFFDF9;border-color:var(--brand)}
.wiz-step-pill.done{background:#E8F7EF;color:#0F6B41;border-color:#A3CFBB}
.industry-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:12px 0}
.industry-btn{padding:14px 13px;border-radius:14px;border:1px solid var(--line);background:var(--surface);text-align:left;cursor:pointer;font:inherit;transition:border-color .14s,transform .14s}
.industry-btn:hover{transform:translateY(-1px);border-color:var(--brand)}
.industry-btn.on{border:2px solid var(--rose);background:var(--rose-soft)}
.industry-btn b{display:block;font-size:14.5px;color:var(--ink);margin-top:4px}
.industry-btn small{display:block;font-size:12px;color:var(--mute);margin-top:3px}
.contrast-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;margin-top:8px}
.contrast-pill.ok{background:#E8F7EF;color:#0F6B41;border:1px solid #A3CFBB}
.contrast-pill.warn{background:#FFF3CD;color:#7A5200;border:1px solid #FFE08A}
.pass-head{padding-right:56px;min-height:58px}
.pass .format-chip{display:inline-block;font-size:10px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;padding:3px 9px;border-radius:99px;background:rgba(255,255,255,.18);margin-bottom:6px}
.pass .brand{font-weight:900;font-size:21px;letter-spacing:-.01em;line-height:1.1;word-break:break-word}
.pass .tag{font-size:12.5px;opacity:.88;margin-top:3px}
.goal,.unlocked{margin:14px 0 6px;font-size:13px;font-weight:600;padding:9px 12px;border-radius:11px;background:rgba(255,255,255,.15);line-height:1.35}
.unlocked{display:flex;align-items:flex-start;gap:7px;background:#FFFDF9;color:#122636;border-left:4px solid var(--c2);font-weight:700;box-shadow:0 6px 16px rgba(0,0,0,.16)}
.stamps{display:grid;gap:9px;margin:14px 0 6px}
.stamp{aspect-ratio:1;border-radius:50%;border:1.8px dashed rgba(255,255,255,.65);display:grid;place-items:center;font-weight:800;font-size:14.5px;line-height:1;opacity:.92}
.stamp.full{background:var(--c2);color:var(--c2fg,#122636);border:2px solid rgba(255,255,255,.35);opacity:1;font-size:16px;box-shadow:0 3px 8px rgba(0,0,0,.18)}
.stamp.gift:not(.full){border-color:var(--c2);color:var(--c2);border-style:solid;font-size:16px}
.stamp.gift.full{background:linear-gradient(135deg,#F59E0B,#FDE047);color:#122636;border:2px solid #FFFDF9;box-shadow:0 0 0 3px rgba(253,224,71,.34);font-size:18px}
.coupon-box{border:1.8px dashed var(--c2);border-radius:14px;padding:14px;text-align:center;margin:14px 0 6px;background:rgba(0,0,0,.15)}
.coupon-box b{display:block;font-size:19px;letter-spacing:.02em}
.note{font-size:12px;opacity:.86;margin:6px 0 0}
.big{font-size:42px;font-weight:900;line-height:1.05;margin-top:12px}.big small{font-size:13.5px;font-weight:600;opacity:.86}
.bar{height:10px;background:rgba(255,255,255,.24);border-radius:99px;overflow:hidden;margin:10px 0 4px}
.bar>div{height:100%;background:var(--c2);border-radius:99px}
.tiers{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;margin-top:12px}
.tier{border:1.5px solid rgba(255,255,255,.55);border-radius:10px;padding:7px 8px;font-size:12px;opacity:.7}
.tier.on{opacity:1;background:var(--c2);color:var(--c1);border-color:var(--c2)}.tier b{display:block;font-size:13.5px}
.pass-foot{display:flex;justify-content:space-between;align-items:flex-end;margin-top:18px;gap:12px}
.who{flex:1 1 auto;min-width:0}
.who small{display:block;opacity:.78;font-size:10.5px;text-transform:uppercase;letter-spacing:.05em}
.who b{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:15.5px;line-height:1.22;word-break:normal;overflow-wrap:break-word}
.qrwrap{text-align:center;flex-shrink:0}.qrbox{width:94px;height:94px;background:#fff;border-radius:11px;padding:7px;color:#000}
.qrbox svg{width:100%;height:100%;display:block}.qrbox.ghost{opacity:.35}
.code{font:700 12px ui-monospace,Consolas,monospace;letter-spacing:.12em;margin-top:5px}
.offline-note,.netbar{background:#FFF8E6;color:#664D03;border:1px solid #F5DC9B;border-radius:12px;padding:10px 13px;font-size:13px;margin:0 auto 12px;max-width:360px}
.netbar{max-width:none}.netbar.ok{background:#EAF7F0;color:#0D5232;border-color:#B7DFC9}.netbar button{margin-left:8px}

/* ---- Merchant Studio Dashboard ---- */
.dash{display:grid;grid-template-columns:minmax(0,1fr) 365px;gap:24px;padding-bottom:54px}
@media(max-width:960px){.dash{grid-template-columns:1fr}}
.tabs{display:flex;gap:4px;margin:12px 0 18px;padding:5px;border-radius:14px;background:var(--linen);border:1px solid rgba(33,70,96,.10);overflow-x:auto;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tabs button{padding:8px 14px;border-radius:10px;border:0;background:transparent;font:inherit;font-weight:600;cursor:pointer;font-size:13px;color:var(--mute);white-space:nowrap;transition:all .14s}
.tabs button:hover{color:var(--ink)}
.tabs button.on{background:var(--surface);color:var(--ink);box-shadow:0 2px 8px rgba(18,38,54,.08)}
.stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:10px;margin-bottom:14px}
.stat{background:var(--surface);border:1px solid rgba(33,70,96,.10);border-radius:15px;padding:15px}
.stat b{display:block;font-size:23px;color:var(--ink);letter-spacing:-.02em}
.stat span{font-size:12px;color:var(--mute)}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th,td{text-align:left;padding:10px 8px;border-bottom:1px solid rgba(33,70,96,.10)}
th{font-size:11px;color:var(--mute);text-transform:uppercase;letter-spacing:.06em;font-weight:700}
.table-wrap{overflow-x:auto}
.seg{display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:6px}
.seg button{padding:9px 8px;border:1px solid var(--line);background:var(--surface);border-radius:10px;cursor:pointer;font:600 13px inherit;color:var(--mute);transition:all .12s}
.seg button.on{background:var(--brand);color:#FFFDF9;border-color:var(--brand)}
.linkbox{display:flex;gap:8px}.linkbox input{font-size:13px;background:var(--bg)}
.spark{display:flex;align-items:flex-end;gap:5px;height:72px;margin-top:8px}.spark div{flex:1;background:var(--brand);border-radius:5px 5px 0 0;min-height:3px;opacity:.88}

/* ---- Customer Card, Tap-to-Review & Staff Scanner ---- */
.center{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px}
.panel{width:100%;max-width:400px}
.wallet-btns{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
.wallet-dark{background:#121921;color:#fff;border-color:#121921;font-size:13px;padding:11px 12px}
.wallet-dark:hover{background:#1F2B38;color:#fff}
.stars{display:flex;justify-content:center;gap:8px;margin:16px 0}
.star-btn{width:52px;height:52px;border-radius:14px;border:1.5px solid var(--line);background:#fff;font-size:26px;cursor:pointer;transition:transform .12s,background .12s}
.star-btn.on{background:#FEF3C7;border-color:#F59E0B;color:#D97706;transform:scale(1.06)}
.staff-card{background:#fff;border:1px solid var(--line);border-radius:18px;padding:18px;margin-top:14px}
.actions{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
.actions .btn{padding:14px 10px;font-size:14.5px}
video#cam{width:100%;border-radius:14px;background:#000;max-height:260px;object-fit:cover}
.kv{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--line);font-size:14px}

/* ---- Dedicated Kadi Staff App (Deep Harbor Operator Theme) ---- */
body.staff-pwa{background:#081521;background-image:radial-gradient(ellipse 70% 42% at 86% 0%,rgba(200,62,118,.14),transparent 56%),radial-gradient(ellipse 60% 45% at 12% 0%,rgba(33,70,96,.40),transparent 60%);color:#FAF6F0;min-height:100vh}
body.staff-pwa h1,body.staff-pwa h2,body.staff-pwa h3,body.staff-pwa .logo{color:#FAF6F0}
body.staff-pwa .muted{color:#B8C7D6}
body.staff-pwa label{color:#DCE6F0}
body.staff-pwa .card-box,body.staff-pwa .staff-card,body.staff-pwa details.adv-details{background:#0E2030;border-color:#1E3A54;color:#FAF6F0;box-shadow:0 16px 40px rgba(0,0,0,.34)}
body.staff-pwa details.adv-details>summary{color:#FAF6F0}
body.staff-pwa details.adv-details>.adv-body{border-color:#1E3A54}
body.staff-pwa input,body.staff-pwa select{background:#091724;border-color:#24435E;color:#FAF6F0}
body.staff-pwa input:focus,body.staff-pwa select:focus{border-color:#F28FB2;box-shadow:0 0 0 3px rgba(242,143,178,.16)}
body.staff-pwa .btn{background:#162D42;border-color:#24435E;color:#FAF6F0}
body.staff-pwa .btn:hover{background:#1E3B56;border-color:#F28FB2}
body.staff-pwa .btn.brand{background:linear-gradient(135deg,#D95B8F,#B83A6E);border-color:#D95B8F;color:#FAF6F0}
body.staff-pwa .btn.primary{background:#2AB673;border-color:#2AB673;color:#041A10}
body.staff-pwa .badge-pill{background:rgba(217,91,143,.16);border-color:rgba(242,143,178,.38);color:#F5A3C0}
body.staff-pwa .kv,body.staff-pwa th,body.staff-pwa td{border-color:#1B344B}
body.staff-pwa th{color:#E5B567}
.verdict-card{border-radius:18px;padding:18px;margin-top:14px;border:1.5px solid #2AB673;background:rgba(42,182,115,.13);color:#FAF6F0}
.verdict-card.bad{border-color:#FB7185;background:rgba(190,18,60,.20)}

/* ---- 24/7 Support Center Drawer & Floating Pill ---- */
.sup-fab{position:fixed;right:18px;bottom:18px;z-index:60;display:inline-flex;align-items:center;gap:8px;padding:10px 15px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:linear-gradient(135deg,#214660 0%,#152F44 65%,#C83E76 155%);color:#FFFDF9;font:700 13px inherit;cursor:pointer;box-shadow:0 12px 28px rgba(18,38,54,.26);transition:transform .14s,filter .14s}
.sup-fab:hover{transform:translateY(-2px);filter:brightness(1.06)}
.sup-dot{width:8px;height:8px;border-radius:50%;background:#34D399;display:inline-block;box-shadow:0 0 0 3px rgba(52,211,153,.25)}
.sup-backdrop{position:fixed;inset:0;z-index:70;background:rgba(8,21,33,.46);backdrop-filter:blur(3px)}
.sup-drawer{position:fixed;top:0;right:0;bottom:0;z-index:75;width:min(410px,100vw);background:var(--surface);color:var(--ink);box-shadow:-16px 0 42px rgba(8,21,33,.22);display:flex;flex-direction:column;border-left:1px solid var(--line)}
.sup-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:16px 18px;border-bottom:1px solid var(--line)}
.sup-live{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#0F6B41}
.sup-tabs{margin:12px 18px 0}
.sup-body{padding:14px 18px 24px;overflow-y:auto;flex:1}
.sup-steps{list-style:none;padding:0;margin:0;display:grid;gap:9px;counter-reset:st}
.sup-steps li{counter-increment:st;position:relative;padding:10px 12px 10px 40px;border-radius:12px;border:1px solid var(--line);background:var(--bg)}
.sup-steps li::before{content:counter(st);position:absolute;left:11px;top:11px;width:20px;height:20px;border-radius:50%;background:var(--brand);color:#FFFDF9;font:800 11px ui-monospace,Consolas,monospace;display:grid;place-items:center}
.sup-steps li b{display:block;font-size:13.5px;margin-bottom:2px}
.sup-steps li span{display:block;font-size:12.5px;color:var(--mute);line-height:1.45}
.sup-chips{display:flex;flex-wrap:wrap;gap:6px}
.sup-chip{padding:6px 10px;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--ink);font:600 12px inherit;cursor:pointer;transition:border-color .12s,background .12s}
.sup-chip:hover{border-color:var(--brand);background:var(--linen)}
.sup-answer{padding:13px 14px;border-radius:14px;border:1px solid var(--line);background:var(--bg)}
body.staff-pwa .sup-drawer{background:#0E2030;color:#FAF6F0;border-color:#1E3A54}
body.staff-pwa .sup-head{border-color:#1E3A54}
body.staff-pwa .sup-live{color:#6EE7B7}
body.staff-pwa .sup-steps li,body.staff-pwa .sup-answer,body.staff-pwa .sup-chip{background:#091724;border-color:#24435E;color:#FAF6F0}
body.staff-pwa .sup-steps li span{color:#B8C7D6}
body.staff-pwa .sup-drawer textarea{background:#091724;border-color:#24435E;color:#FAF6F0}
@media print{.sup-fab,.sup-drawer,.sup-backdrop{display:none!important}}

/* ---- Printable A5 Counter & Table Standee ---- */
.poster{width:148mm;min-height:210mm;margin:20px auto;background:var(--c1);color:var(--fg);border-radius:6mm;padding:14mm;text-align:center;position:relative;overflow:hidden}
.poster::before{content:"";position:absolute;right:-40mm;top:-40mm;width:110mm;height:110mm;border-radius:50%;background:var(--c2)}
.poster>*{position:relative}
.poster h1{font-size:14mm;text-transform:uppercase;margin:6mm 0 2mm}
.poster .qrbig{width:88mm;height:88mm;background:#fff;margin:9mm auto 6mm;padding:5mm;border-radius:5mm;color:#000}
.poster .qrbig svg{width:100%;height:100%}
.poster .cta{font-size:8.5mm;font-weight:900}
.poster .sub{font-size:4.8mm;margin-top:3mm}
@media print{@page{size:A5;margin:0}body{background:#fff}.noprint{display:none!important}.poster{margin:0;border-radius:0;width:148mm;height:210mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}.poster *{-webkit-print-color-adjust:exact;print-color-adjust:exact}}`;

export const KADI_INDEX_HTML = `<!DOCTYPE html>
<html lang="en-KE">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kadi — Digital Loyalty Cards, M-Pesa Auto-Stamp &amp; Reviews for Kenya</title>
<meta name="description" content="No-app digital loyalty cards for Apple Wallet, Google Wallet &amp; Web that stamp themselves when customers pay via M-Pesa or card. Built in Nairobi for cafés, restaurants, salons, lounges, and retail. Plans from KSh 1,500/month.">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Kadi by 7Star Labs">
<meta property="og:url" content="https://kadi.7starlabs.com/">
<meta property="og:title" content="Kadi — Loyalty Cards That Stamp Themselves via M-Pesa">
<meta property="og:description" content="Apple Wallet, Google Wallet &amp; Web loyalty cards with M-Pesa Till auto-stamping, 2-min anti-fraud QR codes, and policy-safe Google reviews. Plans from KSh 1,500/mo.">
<meta property="og:image" content="https://kadi.7starlabs.com/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Kadi — Loyalty Cards That Stamp Themselves via M-Pesa">
<meta name="twitter:description" content="No-app digital loyalty cards for Kenyan cafés, lounges, salons &amp; shops. Apple Wallet, Google Wallet, 0% commission.">
<meta name="twitter:image" content="https://kadi.7starlabs.com/og-image.png">
<link rel="stylesheet" href="/style.css?v=46">
<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.svg" type="image/svg+xml"><meta name="theme-color" content="#214660">
</head>
<body>
<a href="#mainContent" class="skip-link">Skip to main content</a>
<header class="nav-header">
  <div class="wrap nav">
    <div style="display:flex;align-items:center;gap:10px">
      <a class="logo" href="/">Kadi<span>.</span></a>
      <a href="https://7starlabs.com/" class="badge-pill nav-sub-badge" style="text-decoration:none;font-size:11px">by 7Star Labs</a>
    </div>
    <nav class="nav-links" aria-label="Primary">
      <a href="#how">How It Works</a>
      <a href="#industries">Preview &amp; ROI</a>
      <a href="#pricing">Pricing</a>
      <a href="#faq">FAQ</a>
      <a href="https://manager.kadi.7starlabs.com">Manager App</a>
      <a href="https://staff.kadi.7starlabs.com">Staff App</a>
    </nav>
    <div style="display:flex;gap:8px;align-items:center">
      <a class="btn ghost small" href="https://manager.kadi.7starlabs.com" id="navLogin">Manager App</a>
      <a class="btn brand small" href="/start">Start Free →</a>
      <button type="button" class="nav-menu-btn" id="mobileMenuBtn" aria-expanded="false" aria-controls="mobileNavDrawer" aria-label="Open navigation menu">☰</button>
    </div>
  </div>
  <nav class="mobile-nav-drawer" id="mobileNavDrawer" aria-label="Mobile navigation">
    <a href="#how">How It Works</a>
    <a href="#industries">Preview &amp; ROI</a>
    <a href="#pricing">Pricing</a>
    <a href="#faq">FAQ</a>
    <a href="https://manager.kadi.7starlabs.com">Manager Web App</a>
    <a href="https://staff.kadi.7starlabs.com">Staff Web App</a>
    <a href="/j/westlands-roast">Try Live Demo Card (ROAS42)</a>
  </nav>
</header>

<main id="mainContent" class="wrap">
  <section class="hero">
    <div>
      <span class="badge-pill" style="margin-bottom:14px">14-Day Free Trial · Apple &amp; Google Wallet · 0% Commission</span>
      <h1>Loyalty cards that <span class="serif-em">stamp themselves</span> when customers pay.</h1>
      <p class="lead">Guests scan your QR once. Stamps add automatically on M-Pesa Till payments — or manually in 1 tap via the Staff App. Built in Nairobi for cafés, lounges, salons, car washes, and shops.</p>

      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <a class="btn brand" href="/start">Create Your Card in 5 Min →</a>
        <a class="btn" href="/j/westlands-roast">Try Live Demo Card →</a>
      </div>

      <details class="adv-details join-code-strip">
        <summary>Guest at a counter? Enter 6-character venue code</summary>
        <div class="adv-body">
          <form id="joinCodeForm" autocomplete="off">
            <div style="display:flex;gap:8px">
              <input id="joinCodeIn" aria-label="6-character venue join code" placeholder="Try ROAS42" maxlength="24" autocapitalize="characters" style="font:800 15px ui-monospace,Consolas,monospace" required>
              <button class="btn primary small" type="submit" id="joinCodeBtn" style="white-space:nowrap">Open Card</button>
            </div>
            <div class="err" id="joinCodeErr" role="alert" style="min-height:0;margin:4px 0 0"></div>
          </form>
        </div>
      </details>
    </div>

    <div>
      <div class="demo-pills" id="demoPills">
        <button type="button" data-dk="stamp" class="on">Stamps</button>
        <button type="button" data-dk="points">Points</button>
        <button type="button" data-dk="tier">VIP Tiers</button>
        <button type="button" data-dk="prepaid">Prepaid</button>
        <button type="button" data-dk="membership">Membership</button>
        <button type="button" data-dk="multivisit">Punch Pass</button>
        <button type="button" data-dk="coupon">Voucher</button>
      </div>
      <div class="hero-3d-stage" id="hero3dStage">
        <div class="hero-3d-glow" aria-hidden="true"></div>
        <div class="hero-3d-deck" id="hero3dDeck">
          <div class="hero-deck-back hero-deck-back-2" aria-hidden="true"></div>
          <div class="hero-deck-back hero-deck-back-1" aria-hidden="true"></div>
          <div id="demo" class="hero-deck-front"></div>
          <div class="hero-float-chip hero-float-mpesa" id="heroMpesaChip" aria-hidden="true"><span class="chip-dot"></span><span>M-Pesa Auto-Stamp</span></div>
          <div class="hero-float-chip hero-float-shield" aria-hidden="true"><span>🔒 2-Min Anti-Fraud QR</span></div>
        </div>
      </div>
      <div class="sim-bar" id="heroSimWrap" aria-live="polite">
        <div class="sim-actions">
          <button type="button" class="btn brand small" id="simMpesaBtn" style="flex:1">⚡ Simulate KSh 500 M-Pesa Pay</button>
          <button type="button" class="btn small" id="simResetBtn">Reset</button>
        </div>
        <div id="simEventFeed" class="sim-feed">Tap above to test live M-Pesa auto-stamping, 2-min anti-fraud QR, and policy-safe guest feedback.</div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid rgba(33,70,96,.10);font-size:11.5px;color:var(--mute);flex-wrap:wrap">
          <span> Apple Wallet · Google Wallet · PWA</span>
          <a href="/j/westlands-roast" style="font-weight:700;text-decoration:none">Open real pass (ROAS42) →</a>
        </div>
      </div>
    </div>
  </section>

  <div class="rail-strip" aria-label="Supported Payment Methods and Wallets">
    <span class="muted" style="font-size:12.5px;font-weight:600;margin-right:4px">Built for Kenya</span>
    <span class="rail-chip">M-Pesa Till &amp; Paybill</span>
    <span class="rail-chip">Apple &amp; Google Wallet</span>
    <span class="rail-chip">Airtel Money &amp; Cards</span>
    <span class="rail-chip">QR + Web NFC</span>
    <span class="rail-chip">KDPA 2019 Compliant</span>
  </div>

  <section id="how">
    <div class="sec-title">
      <span class="badge-pill">Zero Hardware · Live Today</span>
      <h2>From table QR to <span class="serif-em">repeat regular</span> in 3 steps</h2>
      <p class="muted">No POS replacement, no plastic cards, and no app store downloads for your guests.</p>
    </div>
    <div class="steps-grid">
      <article class="step-card">
        <span class="step-num">STEP 01 · ENROLL ONCE</span>
        <h3>Guest scans QR or taps NFC</h3>
        <p>Takes 10 seconds on any Android or iPhone camera — or via the 6-character code printed on your standee. Saves straight to Apple Wallet, Google Wallet, or Home Screen.</p>
      </article>
      <article class="step-card">
        <span class="step-num">STEP 02 · PAY NORMALLY</span>
        <h3>Pays your own M-Pesa Till or card</h3>
        <p>100% of customer money settles directly into your existing Buy Goods Till, Paybill, Paystack, or Pesapal account. Kadi matches their phone and ticks the stamp automatically.</p>
      </article>
      <article class="step-card">
        <span class="step-num">STEP 03 · RETAIN &amp; PROTECT</span>
        <h3>Anti-fraud rewards &amp; honest reviews</h3>
        <p>Redemption QR codes rotate every 2 minutes so WhatsApp screenshots fail. Every guest gets equal access to post a public Google review or message your manager privately — zero review gating.</p>
      </article>
    </div>
  </section>

  <section id="industries">
    <div class="sec-title">
      <span class="badge-pill">Interactive Industry Previews</span>
      <h2>See how Kadi looks on <span class="serif-em">your counter</span> — and what it earns</h2>
      <p class="muted">Explore sample Nairobi venue setups to preview your counter standee, guest pass, cashier terminal, and projected KSh repeat revenue — or test live code <code>ROAS42</code>.</p>
    </div>

    <div class="ind-tabs" id="indTabs" role="tablist" aria-label="Business industry presets">
      <button type="button" class="ind-tab on" data-ind-tab="cafe">☕ Café &amp; Eatery</button>
      <button type="button" class="ind-tab" data-ind-tab="salon">💇 Salon &amp; Barber</button>
      <button type="button" class="ind-tab" data-ind-tab="lounge">🥂 Lounge &amp; Grill</button>
      <button type="button" class="ind-tab" data-ind-tab="carwash">🚗 Car Wash</button>
      <button type="button" class="ind-tab" data-ind-tab="retail">🛍️ Retail &amp; Pharmacy</button>
    </div>

    <div class="trio-grid" id="counterTrio">
      <div class="trio-panel">
        <div>
          <div class="trio-tag"><span>01 · Counter Standee</span><span>Print-Ready A5 PDF</span></div>
          <div class="acrylic-stand" id="trioStandee" style="background:#214660">
            <div style="font-size:10px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;opacity:.9" id="trioBizName">WESTLANDS ROAST</div>
            <div style="font-size:16px;font-weight:900;margin-top:3px">SCAN &amp; EARN REWARDS</div>
            <div class="acrylic-qr" id="trioQrBox"></div>
            <div style="font-size:12px;font-weight:700" id="trioRewardLine">6 Stamps = Free Barista Drink</div>
            <div class="acrylic-fallback">Camera broken? kadi.7starlabs.com<br><span style="color:#C83E76" class="mono" id="trioJoinCode">CODE: ROAS42</span></div>
          </div>
          <div class="acrylic-base" aria-hidden="true"></div>
        </div>
        <p class="muted" style="font-size:12.5px;margin:12px 0 0;text-align:center">Download vector A5 &amp; A4 print PDFs immediately after signup.</p>
      </div>

      <div class="trio-panel">
        <div>
          <div class="trio-tag"><span>02 · Guest Phone Pass</span><span>Apple &amp; Google Wallet</span></div>
          <div id="trioPassBox"></div>
        </div>
        <p class="muted" style="font-size:12.5px;margin:12px 0 0;text-align:center">Updates automatically on payment with lock-screen geofence &amp; encrypted push alerts.</p>
      </div>

      <div class="trio-panel">
        <div>
          <div class="trio-tag"><span>03 · Cashier Staff App</span><span>Named PIN Audit</span></div>
          <div class="staff-mock">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
              <span style="font-weight:800;font-size:14px">Kadi<span style="color:#F28FB2">.</span> Staff</span>
              <span style="font-size:11px;padding:3px 8px;border-radius:99px;background:rgba(42,182,115,.18);color:#6EE7B7;font-weight:700">● Online PWA</span>
            </div>
            <div style="background:#0E2030;border:1px solid #2AB673;border-radius:13px;padding:12px">
              <div style="font-size:11px;font-weight:800;color:#6EE7B7;letter-spacing:.06em;text-transform:uppercase">✓ LIVE TOTP VERIFIED · REPLAY LOCKED</div>
              <div style="font-size:15px;font-weight:800;margin-top:4px" id="trioStaffGuest">Wanjiku Kamau</div>
              <div style="font-size:12.5px;color:#B8C7D6;margin-top:3px" id="trioStaffPerk">Unlocked: Free Barista Cappuccino</div>
              <div class="mono" style="font-size:11px;color:#E5B567;margin-top:8px">Cashier: Mercy W. (PIN #2) · 15m Undo</div>
            </div>
            <div style="margin-top:10px;display:grid;grid-template-columns:1fr 1fr;gap:7px;font-size:11.5px;text-align:center">
              <div style="background:#0E2030;border:1px solid #1E3A54;border-radius:10px;padding:8px"><b style="display:block;font-size:15px;color:#FAF6F0" id="trioStaffCount">42</b><span style="color:#B8C7D6">Today Stamps</span></div>
              <div style="background:#0E2030;border:1px solid #1E3A54;border-radius:10px;padding:8px"><b style="display:block;font-size:15px;color:#6EE7B7">0</b><span style="color:#B8C7D6">Screenshot Fraud</span></div>
            </div>
          </div>
        </div>
        <p class="muted" style="font-size:12.5px;margin:12px 0 0;text-align:center">Runs on any counter smartphone — no camera needed to type 8-digit code.</p>
      </div>
    </div>

    <div class="roi-grid">
      <div class="card-box">
        <span class="badge-pill" id="roiBadge">Café &amp; Eatery Preset</span>
        <h3 style="margin-top:10px;font-size:20px">Estimate your monthly repeat revenue</h3>
        <p class="muted" id="roiRuleDesc" style="margin:0 0 14px;font-size:13.5px">Recommended rule: 1 stamp per KSh 450 · 6 stamps = Free Barista Drink (~8% reward cost).</p>

        <label for="roiCust" style="display:flex;justify-content:space-between;margin-top:8px">
          <span>Daily paying customers</span>
          <strong class="mono" id="roiCustVal">75 guests / day</strong>
        </label>
        <input id="roiCust" class="roi-range" type="range" min="15" max="350" step="5" value="75">

        <label for="roiSpend" style="display:flex;justify-content:space-between;margin-top:14px">
          <span>Average spend per visit</span>
          <strong class="mono" id="roiSpendVal">KSh 650</strong>
        </label>
        <input id="roiSpend" class="roi-range" type="range" min="250" max="5000" step="50" value="650">

        <div style="margin-top:18px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
          <a class="btn brand" id="roiStartCta" href="/start?industry=cafe&amp;plan=biashara" style="flex:1">Build This Café Card in 5 Min →</a>
        </div>
      </div>

      <div class="roi-out-card">
        <div>
          <div style="font-size:11.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.86">Conservative Monthly Lift (22% Enrollment · +1 Extra Visit/Mo)</div>
          <div class="roi-big mono" id="roiMonthlyKes">+KSh 280,995 / mo</div>
          <div style="font-size:13.5px;opacity:.92" id="roiSubLine">From ~495 extra repeat regular visits per month (net of ~8% reward cost).</div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:18px;padding-top:16px;border-top:1px solid rgba(255,255,255,.18)">
          <div>
            <div style="font-size:11.5px;opacity:.8">Return vs. Biashara (KSh 4,500)</div>
            <div class="mono" style="font-size:21px;font-weight:900;color:#FDE68A" id="roiMultiple">62× ROI</div>
          </div>
          <div>
            <div style="font-size:11.5px;opacity:.8">Plan Payback Speed</div>
            <div class="mono" style="font-size:21px;font-weight:900;color:#6EE7B7" id="roiPayback">&lt; 2 days</div>
          </div>
        </div>
      </div>
    </div>
  </section>

  <section id="features" class="features">
    <div class="card-box"><h3>M-Pesa Auto-Stamp or Manual</h3><p class="muted">Connect your Till for hands-free stamping, or start immediately with 1-tap manual stamping in the Staff App.</p></div>
    <div class="card-box"><h3>Apple &amp; Google Wallet</h3><p class="muted">Saves straight to iPhone Wallet, Google Wallet, or phone browser — zero app store download required.</p></div>
    <div class="card-box"><h3>Screenshot-Proof Rewards</h3><p class="muted">Redemption QR codes rotate every 2 minutes and lock after one scan, with named PINs for every cashier.</p></div>
    <div class="card-box"><h3>7 Card Formats</h3><p class="muted">Stamp cards, points, VIP tiers, prepaid KSh wallets, monthly memberships, punch passes, and vouchers.</p></div>
    <div class="card-box"><h3>Honest Google Reviews</h3><p class="muted">Every guest can post a public Google or TripAdvisor review or message your manager privately — zero gating.</p></div>
    <div class="card-box"><h3>Dedicated Manager &amp; Staff Apps</h3><p class="muted">Installable web apps for owners (<code>manager.kadi.7starlabs.com</code>) and counter staff (<code>staff.kadi.7starlabs.com</code>) with 24/7 support.</p></div>
  </section>

  <section id="pricing">
    <div class="sec-title">
      <span class="badge-pill">0% Commission · Cancel Anytime</span>
      <h2>Simple Kenyan Shilling pricing</h2>
      <p class="muted">Start free for 14 days. Unlimited members on every plan, billed via M-Pesa or card.</p>
      <div class="bill-toggle" id="kadiBillToggle" role="group" aria-label="Billing period">
        <button type="button" data-kb="monthly" class="on">Monthly</button>
        <button type="button" data-kb="annual">Annual (2 Months Free)</button>
      </div>
    </div>

    <div class="tier-grid">
      <article class="tier-card">
        <div>
          <span class="badge-pill">Duka</span>
          <div class="tier-price" data-kp="duka">KSh 1,500 <small>/ month</small></div>
          <div class="tier-sub" data-ks="duka">14-day free trial · Pay via M-Pesa</div>
          <p class="muted" style="margin:0">For single cafés, barbershops, car washes, and boutiques replacing paper cards.</p>
          <ul class="tier-list">
            <li>Unlimited members &amp; visits</li>
            <li>Stamp &amp; Points loyalty cards</li>
            <li>Google Review stand &amp; private feedback inbox</li>
            <li>Up to 3 named staff PINs</li>
            <li>Print-ready A5 &amp; A4 QR posters</li>
          </ul>
        </div>
        <a class="btn primary" id="ctaPlanDuka" href="/start?plan=duka" data-plan-key="duka" data-pick-plan="Duka Starter (KSh 1,500/mo)">Start Free · Duka →</a>
      </article>

      <article class="tier-card pop">
        <span class="tier-pop-tag">Most Popular</span>
        <div>
          <span class="badge-pill">Biashara</span>
          <div class="tier-price" data-kp="biashara">KSh 4,500 <small>/ month</small></div>
          <div class="tier-sub" data-ks="biashara">All 7 card formats + M-Pesa Auto-Stamp</div>
          <p class="muted" style="margin:0">For busy restaurants, lounges, salons, clinics, and fitness studios.</p>
          <ul class="tier-list">
            <li>All 7 formats including Prepaid Wallets &amp; VIP Tiers</li>
            <li>Automatic M-Pesa Till &amp; Paybill stamping</li>
            <li>0% commission on customer top-ups &amp; passes</li>
            <li>Automated birthday treats &amp; lapsed-guest win-backs</li>
            <li>Up to 10 named staff PINs + 15-minute undo</li>
          </ul>
        </div>
        <a class="btn brand" id="ctaPlanBiashara" href="/start?plan=biashara" data-plan-key="biashara" data-pick-plan="Biashara Growth (KSh 4,500/mo)">Start Free · Biashara →</a>
      </article>

      <article class="tier-card">
        <div>
          <span class="badge-pill">Enterprise</span>
          <div class="tier-price" data-kp="enterprise">KSh 9,500 <small>/ month</small></div>
          <div class="tier-sub" data-ks="enterprise">Multi-branch (+KSh 1,200/branch)</div>
          <p class="muted" style="margin:0">For hospitality groups and multi-location brands connecting POS or WhatsApp AI.</p>
          <ul class="tier-list">
            <li>Everything in Biashara</li>
            <li>Unlimited staff PINs &amp; branch locations</li>
            <li>Custom POS, Paystack, Pesapal &amp; Daraja webhooks</li>
            <li>CSV accounting exports &amp; shift audit logs</li>
            <li>Optional 7Star 24/7 WhatsApp AI integration</li>
          </ul>
        </div>
        <a class="btn primary" id="ctaPlanEnterprise" href="/start?plan=enterprise" data-plan-key="enterprise" data-pick-plan="Enterprise (KSh 9,500/mo)">Start Free · Enterprise →</a>
      </article>
    </div>
  </section>

  <section id="faq" class="faq-wrap">
    <div class="sec-title">
      <span class="badge-pill">Straight Answers</span>
      <h2>Questions Kenyan owners ask <span class="serif-em">before going live</span></h2>
    </div>
    <details class="adv-details" open>
      <summary>Does customer M-Pesa money pass through Kadi?</summary>
      <div class="adv-body muted"><b>Never.</b> Customers pay your own Safaricom Buy Goods Till, Paybill, Paystack, or Pesapal account directly at <b>0% commission</b>. Kadi only receives the payment notification to award stamps or points on the customer&#39;s card.</div>
    </details>
    <details class="adv-details">
      <summary>Can we launch today even before linking our M-Pesa Till webhook?</summary>
      <div class="adv-body muted"><b>Yes — in under 5 minutes.</b> Download and print your A5 counter poster immediately after signup. Your cashiers can award stamps and redeem rewards right away using their personal 4–8 digit PIN on <code>/staff</code>, and you can connect automatic Till webhooks anytime in <i>Connect Till</i>.</div>
    </details>
    <details class="adv-details">
      <summary>How does Kadi prevent WhatsApp screenshot fraud or cashier sweethearting?</summary>
      <div class="adv-body muted">Customer redemption QR codes rotate every <b>2 minutes</b> with a live Nairobi EAT clock and lock permanently on the first scan — so forwarded gallery screenshots fail immediately. Every cashier also uses a unique named PIN with a full shift audit table and 15-minute undo window.</div>
    </details>
    <details class="adv-details">
      <summary>What if a customer&#39;s phone camera is broken or club reception is weak?</summary>
      <div class="adv-body muted">Every printed poster displays a bold 6-character fallback code so any guest can join from <code>kadi.7starlabs.com</code> without a camera. Once opened, both the guest pass and the cashier <code>/staff</code> app cache offline and generate 2-minute tokens without needing constant Wi-Fi.</div>
    </details>
    <details class="adv-details">
      <summary>How do we pay for our Kadi plan after the 14-day free trial?</summary>
      <div class="adv-body muted">Directly inside <i>Merchant Studio → Billing &amp; Account</i> via 1-tap <b>Safaricom M-Pesa STK Push</b> (or annual billing with 2 months free). Your plan upgrades automatically the moment M-Pesa confirms payment.</div>
    </details>
    <details class="adv-details">
      <summary>Is our customer data compliant with Kenya&#39;s Data Protection Act (KDPA 2019)?</summary>
      <div class="adv-body muted">Yes. Every merchant&#39;s member list is strictly isolated, raw cryptographic keys never sit in browser storage, and guests can mute reminders or delete their pass in one tap.</div>
    </details>
  </section>

  <section id="auth" class="card-box auth-section">
    <h3 style="text-align:center;margin-bottom:4px">Merchant Studio</h3>
    <p class="muted" style="text-align:center;margin:0 0 14px;font-size:13.5px">Sign in to manage your venue, or <a href="/start">use the 5-minute card builder</a> if you&#39;re new.</p>
    <div class="seg" style="grid-template-columns:1fr 1fr;margin-bottom:8px">
      <button type="button" id="tabSignup" class="on">Start free trial</button>
      <button type="button" id="tabLogin">Sign in</button>
    </div>
    <form id="authForm" autocomplete="on">
      <label for="email">Business Email</label><input id="email" type="email" autocomplete="email" placeholder="ops@savannahsky.co.ke" required>
      <label for="password">Password</label><input id="password" type="password" minlength="8" autocomplete="new-password" placeholder="8+ characters" required>
      <div class="err" id="authErr" role="alert"></div>
      <button class="btn brand" style="width:100%" id="authBtn">Create business account</button>
    </form>
    <p style="margin:12px 0 0;font-size:13px;text-align:center" id="whatsappLoginWrap"><button type="button" class="link-btn" id="openWhatsappOtp">Sign in or start with WhatsApp verification code</button></p>
    <p style="margin:8px 0 0;font-size:13px;text-align:center" id="forgotWrap" hidden><button type="button" class="link-btn" id="forgot">Forgot password? Reset with recovery key</button></p>
    <div id="otpLoginBox" hidden>
      <label for="loginPhone">Your Mobile / WhatsApp Number</label>
      <div class="row" style="grid-template-columns:1fr auto">
        <input id="loginPhone" type="tel" inputmode="tel" autocomplete="tel" placeholder="0712 345 678">
        <button type="button" class="btn primary" id="loginSendOtpBtn" style="white-space:nowrap">Send Code</button>
      </div>
      <div id="loginOtpVerifyWrap" hidden style="margin-top:10px">
        <div id="loginOtpNotice" class="netbar ok" style="margin-bottom:8px"></div>
        <label for="loginOtpCode">4-Digit Verification Code</label>
        <input id="loginOtpCode" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="1234" style="font:900 20px ui-monospace,Consolas,monospace;letter-spacing:.25em;text-align:center">
        <button type="button" class="btn brand" id="loginVerifyOtpBtn" style="width:100%;margin-top:10px">Open Studio →</button>
      </div>
      <div class="err" id="loginOtpErr" role="alert"></div>
      <p style="margin:10px 0 0;font-size:13px;text-align:center"><button type="button" class="link-btn" id="backEmailAuth">Use email &amp; password instead</button></p>
    </div>
    <form id="resetForm" hidden autocomplete="off">
      <h3 style="margin-top:6px">Reset password</h3>
      <label for="rEmail">Business Email</label><input id="rEmail" type="email" required>
      <label for="rKey">Recovery key</label><input id="rKey" placeholder="ABCD-EFGH-JKMN-PQRS" autocapitalize="characters" required>
      <label for="rPass">New password (8+ characters)</label><input id="rPass" type="password" minlength="8" autocomplete="new-password" required>
      <div class="err" id="rErr" role="alert"></div>
      <button class="btn brand" style="width:100%">Reset password</button>
      <p style="margin:10px 0 0;font-size:13px;text-align:center"><button type="button" class="link-btn" id="backLogin">Back to sign in</button></p>
    </form>
    <div id="keyBox" hidden></div>
  </section>

  <section class="card-box" style="margin-bottom:36px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap">
    <div>
      <span class="badge-pill">24/7 Support &amp; Dedicated Web Apps</span>
      <h3 style="margin:8px 0 4px">Ready to manage your venue or need setup help?</h3>
      <p class="muted" style="margin:0">Open the Manager App, Staff Counter App, or our 24/7 step-by-step Card Guide anytime.</p>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <a class="btn primary small" href="https://manager.kadi.7starlabs.com">Manager App</a>
      <a class="btn small" href="https://staff.kadi.7starlabs.com">Staff App</a>
      <button type="button" class="btn brand small" data-open-support="guide">24/7 Card Setup Help</button>
    </div>
  </section>

  <footer>© 2026 Kadi by <a href="https://7starlabs.com/">7Star Labs</a> · Nairobi, Kenya · <a href="https://manager.kadi.7starlabs.com">Manager App</a> · <a href="https://staff.kadi.7starlabs.com">Staff App</a> · <a href="/start">Card Builder</a> · <a href="mailto:support@7starlabs.com">24/7 Support</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></footer>
</main>
<script defer src="/qrcode.js?v=43"></script>
<script defer src="/lib.js?v=46"></script>
<script defer src="/index.js?v=46"></script>
<script defer src="/support.js?v=43"></script>
</body>
</html>`;

export const KADI_DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Kadi Manager App</title><meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Kadi Manager">
<meta name="theme-color" content="#214660">
<link rel="stylesheet" href="/style.css?v=46">
<link rel="manifest" href="/manager-manifest.webmanifest"><link rel="icon" href="/icon.svg" type="image/svg+xml">
</head><body>
<div class="wrap" style="padding-bottom:64px">
  <nav class="nav">
    <a class="logo" href="/">Kadi<span>.</span> <span class="badge-pill">Manager</span></a>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <span class="muted nav-sub-badge" style="font-size:12.5px" id="who"></span>
      <button type="button" class="btn small" id="openSupportBtn" data-open-support="guide">24/7 Help</button>
      <a class="btn small nav-sub-badge" href="https://staff.kadi.7starlabs.com" target="_blank" rel="noopener">Staff App ↗</a>
      <button type="button" class="btn small" id="installMgrBtn">Install</button>
      <button type="button" class="btn small" id="logout">Sign out</button>
    </div>
  </nav>
  <div id="mgrIosHint" class="netbar" hidden style="margin-bottom:12px">
    On iPhone tap <b>Share → Add to Home Screen</b>. On Android tap menu <b>→ Install App</b>.
  </div>
  <div id="progbar" style="display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap"></div>
  <div class="tabs" id="tabs">
    <button type="button" data-t="overview" class="on">Overview</button>
    <button type="button" data-t="customers">Members</button>
    <button type="button" data-t="settings">Card Design</button>
    <button type="button" data-t="till">Till Setup</button>
    <button type="button" data-t="reviews">Reviews</button>
    <button type="button" data-t="push">Alerts</button>
    <button type="button" data-t="share">Posters &amp; Staff</button>
    <button type="button" data-t="security">Security</button>
    <button type="button" data-t="account">Billing</button>
  </div>
  <div class="dash">
    <div id="content"><div class="card-box"><p class="muted" style="margin:0">Loading Manager App…</p></div></div>
    <aside><div style="position:sticky;top:20px"><p class="muted" style="margin:0 0 8px;font-size:12.5px;font-weight:600;text-align:center">Live Card Preview</p><div id="preview"></div></div></aside>
  </div>
</div>
<script defer src="/qrcode.js?v=44"></script><script defer src="/lib.js?v=46"></script><script defer src="/dashboard.js?v=45"></script><script defer src="/support.js?v=43"></script>
</body></html>`;

export const KADI_JOIN_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Get Your Loyalty Card · Kadi</title><meta name="robots" content="noindex">
<link rel="stylesheet" href="/style.css?v=46">
</head><body>
<div class="center"><div class="panel">
  <div id="tablePill" class="badge-pill" hidden style="margin:0 auto 12px;display:table"></div>
  <div id="pass"></div>
  <form id="f" class="card-box" style="margin-top:16px" hidden>
    <h3 style="margin-bottom:2px">Get your loyalty card</h3>
    <p class="muted" style="margin:0 0 8px;font-size:13px">Takes 10 seconds — no app download needed.</p>
    <label for="name">Your name</label><input id="name" maxlength="60" placeholder="e.g. Alex Kamau" required autocomplete="name">
    <label for="phone" id="phoneLbl">Mobile number (for automatic M-Pesa stamps)</label><input id="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="0712 345 678" required>
    <label for="bm">Birthday <span class="muted" style="font-weight:400">(optional treat)</span></label>
    <div class="row" style="grid-template-columns:1fr 1fr"><select id="bm" aria-label="Birth month"><option value="">Month</option></select><select id="bd" aria-label="Birth day"><option value="">Day</option></select></div>
    <div class="err" id="err" role="alert"></div>
    <button class="btn brand" style="width:100%;margin-top:6px" id="btn">Open My Card →</button>
    <p class="muted" style="font-size:11.5px;margin:10px 0 0;text-align:center">By joining you agree to our <a href="/terms" target="_blank">Terms</a> &amp; <a href="/privacy" target="_blank">Privacy</a>.</p>
  </form>
  <div id="recoverBox" style="margin-top:12px;text-align:center" hidden>
    <a href="#" id="recoverToggle" style="font-size:13.5px;font-weight:600">Already have a card? Find it here</a>
    <form id="recoverF" class="card-box" style="margin-top:10px;text-align:left" hidden>
      <label for="rname" style="margin-top:0">Your name</label><input id="rname" maxlength="60" required>
      <label for="rphone">Mobile number</label><input id="rphone" type="tel" inputmode="tel" required>
      <div class="err" id="rerr" role="alert"></div>
      <button class="btn primary" style="width:100%">Find my card</button>
    </form>
  </div>
  <p id="missing" class="muted" hidden style="text-align:center">This link is no longer active.</p>
</div></div>
<script defer src="/lib.js?v=46"></script><script defer src="/join.js?v=43"></script>
</body></html>`;

export const KADI_CARD_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>My Loyalty Card</title><meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#214660" id="theme">
<link rel="stylesheet" href="/style.css?v=46">
</head><body>
<div class="center"><div class="panel">
  <div id="tableBanner" class="badge-pill" hidden style="margin:0 auto 10px;display:table"></div>
  <div id="geoBanner" class="netbar ok" hidden style="max-width:360px;margin-bottom:12px"></div>
  <div id="pass"><p class="muted" style="text-align:center">Loading your card…</p></div>

  <div id="extras" hidden style="margin-top:14px">
    <p class="muted" id="hint" style="margin:0 0 10px;text-align:center;font-size:13px"></p>

    <div class="wallet-btns">
      <button type="button" class="btn wallet-dark" id="btnGoogleWallet">Google Wallet</button>
      <button type="button" class="btn wallet-dark" id="btnAppleWallet"> Apple Wallet</button>
    </div>

    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:8px">
      <button type="button" class="btn small" id="install" hidden>Install Pass</button>
      <a class="btn small" id="btnReview" href="#">★ Rate Visit</a>
      <button type="button" class="btn small" id="btnPush">Enable Perks</button>
    </div>

    <details id="buyBox" class="adv-details" hidden style="margin-top:14px;padding:15px 18px" open>
      <summary id="buySummary" style="font-size:14px;color:var(--ink)">Pay or Top Up</summary>
      <div class="adv-body">
        <h3 id="buyTitle" style="font-size:15.5px;margin:0 0 3px">Pay or Top Up</h3>
        <p class="muted" id="buyDesc" style="margin:0 0 10px;font-size:13px"></p>
        <div id="billFields" hidden>
          <div class="row" style="grid-template-columns:1fr 1fr">
            <div>
              <label for="billAmt" id="billAmtLbl" style="margin-top:0">Bill Amount</label>
              <input id="billAmt" type="number" inputmode="numeric" min="1" placeholder="Amount">
            </div>
            <div>
              <label for="billTable" style="margin-top:0">Table (optional)</label>
              <input id="billTable" maxlength="24" placeholder="e.g. VIP-1">
            </div>
          </div>
        </div>
        <label for="buyRail">Payment Method</label>
        <select id="buyRail">
          <option value="mpesa_stk">M-Pesa Till / STK Push</option>
          <option value="mpesa_paybill">M-Pesa Paybill</option>
          <option value="airtel_money">Airtel Money</option>
          <option value="pesapal_card">Visa / Mastercard (KSh)</option>
          <option value="till_verified">Counter PDQ / Cash</option>
        </select>
        <div id="buyPhoneWrap">
          <label for="buyPhone">M-Pesa / Mobile Number to Prompt</label>
          <input id="buyPhone" type="tel" inputmode="tel" placeholder="0712 345 678">
        </div>
        <button type="button" class="btn brand" id="buyBtn" style="width:100%;margin-top:10px">Continue</button>
        <div id="buyConfirmBox" class="card-box" hidden style="margin-top:10px;padding:12px">
          <div id="buyConfirmText" style="font-size:13px;font-weight:600;margin-bottom:8px"></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn brand small" id="buyConfirmBtn">Confirm &amp; Pay</button>
            <button type="button" class="btn small" id="buyEditPhoneBtn">Type Different Number</button>
          </div>
        </div>
        <div id="buyStatus" class="muted" style="margin-top:8px;font-size:12.5px"></div>
      </div>
    </details>

    <p class="muted" id="iosHint" hidden style="font-size:12.5px;text-align:center;margin-top:10px">On iPhone: tap <b>Share</b> → <b>Add to Home Screen</b> for 1-tap access.</p>

    <details class="adv-details" style="padding:11px 15px">
      <summary style="font-size:13px;color:var(--mute)">Card options &amp; privacy</summary>
      <div class="adv-body" style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
        <button type="button" class="btn small" id="share">Copy Card Link</button>
        <button type="button" class="btn small" id="btnRotateKey">Reset Security Key</button>
        <button type="button" class="btn small" id="btnMuteAlerts">Mute Expiry Alerts</button>
        <a class="btn small" href="#" id="del" style="color:var(--danger);border-color:rgba(190,18,60,.25)">Delete Card</a>
      </div>
    </details>
  </div>
  <p class="err" id="err" style="text-align:center"></p>
</div></div>
<script defer src="/qrcode.js?v=43"></script><script defer src="/lib.js?v=46"></script><script defer src="/cardpage.js?v=46"></script>
</body></html>`;

export const KADI_REVIEW_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Rate Your Visit · Kadi</title><meta name="robots" content="noindex">
<link rel="stylesheet" href="/style.css?v=46">
</head><body>
<div class="center"><div class="panel">
  <div class="card-box" id="revBox">
    <span class="badge-pill" id="revBadge">Guest Feedback</span>
    <h2 id="revBiz" style="margin-top:10px;font-size:22px">How was your visit today?</h2>
    <p class="muted" id="revSub" style="margin:0">Tap a star below.</p>

    <div class="stars" id="starRow" role="radiogroup" aria-label="Star rating">
      <button type="button" class="star-btn" data-star="1" aria-label="1 star">★</button>
      <button type="button" class="star-btn" data-star="2" aria-label="2 stars">★</button>
      <button type="button" class="star-btn" data-star="3" aria-label="3 stars">★</button>
      <button type="button" class="star-btn" data-star="4" aria-label="4 stars">★</button>
      <button type="button" class="star-btn" data-star="5" aria-label="5 stars">★</button>
    </div>

    <form id="revForm" hidden>
      <div id="revRouteNote" class="netbar ok" style="max-width:none;margin-bottom:10px"></div>
      <div id="revPublicDirect" hidden style="margin-bottom:12px"></div>
      <label for="revName">Your name</label>
      <input id="revName" maxlength="60" required placeholder="Your name">
      <label for="revCode">Card code <span class="muted" style="font-weight:400">(optional)</span></label>
      <input id="revCode" maxlength="16" autocapitalize="characters" placeholder="e.g. AB23CD45">
      <div id="revContactWrap" hidden>
        <label for="revContact">Phone or email so the manager can reach you</label>
        <input id="revContact" maxlength="80" placeholder="Mobile or email">
      </div>
      <div id="revPlatWrap" hidden>
        <label for="revPlat">Preferred public review site</label>
        <select id="revPlat">
          <option value="google">Google Reviews</option>
          <option value="tripadvisor">TripAdvisor</option>
        </select>
      </div>
      <label for="revComment" id="revCommentLbl">Your note</label>
      <textarea id="revComment" rows="3" maxlength="500" placeholder="What stood out?"></textarea>
      <div class="err" id="revErr" role="alert"></div>
      <button class="btn brand" id="revSubmit" style="width:100%;margin-top:8px">Submit Feedback</button>
    </form>

    <div id="revDone" hidden style="text-align:center;padding:12px 0"></div>
  </div>
</div></div>
<script defer src="/lib.js?v=46"></script><script defer src="/review.js?v=43"></script>
</body></html>`;

export const KADI_STAFF_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Kadi Staff</title><meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Kadi Staff">
<meta name="theme-color" content="#081521">
<link rel="manifest" id="staffManifest" href="/staff-manifest.webmanifest">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css?v=46">
</head><body class="staff-pwa">
<div class="wrap" style="max-width:460px;padding-top:16px;padding-bottom:44px">
  <div class="nav">
    <span class="logo">Kadi<span>.</span> <span class="badge-pill" id="biz">Staff</span></span>
    <div style="display:flex;gap:8px;align-items:center">
      <button type="button" class="btn small" id="openSupportBtn" data-open-support="ask">24/7 Help</button>
      <button type="button" class="btn small" id="installStaffBtn">Install</button>
      <button type="button" class="btn small" id="logout" hidden>Lock</button>
    </div>
  </div>
  <div id="staffIosHint" class="netbar" hidden style="background:#162D42;color:#FAF6F0;border-color:#F28FB2;margin-bottom:12px">
    On iPhone tap <b>Share → Add to Home Screen</b>. On Android tap menu <b>→ Install App</b>.
  </div>
  <div id="net" class="netbar" hidden></div>
  <div id="queueBox"></div>

  <form id="loginF" class="card-box" hidden>
    <h3 style="margin-bottom:4px">Staff Sign In</h3>
    <p class="muted" style="margin:0 0 10px;font-size:13px">Enter your venue code and personal 4–8 digit PIN.</p>
    <div id="slugWrap">
      <label for="venueSlug">Venue Code</label>
      <input id="venueSlug" placeholder="e.g. westlands-roast" maxlength="64" autocapitalize="none" autocomplete="off" required>
    </div>
    <label for="pin">Staff PIN</label>
    <input id="pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8" title="Enter 4 to 8 digits (0-9)" autocomplete="off" placeholder="••••" required>
    <div class="err" id="loginErr" role="alert"></div>
    <button class="btn brand" style="width:100%;margin-top:8px">Unlock Terminal</button>
    <p class="muted" style="margin:12px 0 0;font-size:12.5px;line-height:1.5">
      Forgot your PIN? Ask your manager to reset it in <a href="/dashboard" style="color:#F5A3C0">Kadi Manager App</a>.
      Need help? <button type="button" class="link-btn" data-open-support="ask" style="color:#F5A3C0">24/7 Support</button>.
    </p>
  </form>

  <div id="main" hidden>
    <div class="card-box">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
        <h3 style="margin:0">Redeem Reward</h3>
        <span class="muted" style="font-size:12px" id="rewardSummary"></span>
      </div>

      <video id="cam" playsinline muted hidden style="margin:10px 0;border:2px solid #F28FB2"></video>

      <label for="claimIn" style="margin-top:6px">Customer Pass Code</label>
      <div class="row" style="grid-template-columns:1fr auto">
        <input id="claimIn" placeholder="4829-1037" maxlength="140" autocapitalize="characters" autocomplete="off" style="font:800 17px ui-monospace,Consolas,monospace;letter-spacing:.10em">
        <button type="button" class="btn primary" id="redeemOnceBtn">Redeem</button>
      </div>

      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button type="button" class="btn" style="flex:1" id="nfcBtn" hidden>Tap NFC</button>
        <button type="button" class="btn" style="flex:1" id="scanOnceBtn">Scan QR Code</button>
      </div>
      <div class="err" id="err" role="alert"></div>
    </div>

    <div id="verdictBox"></div>

    <details class="adv-details" id="manualTools" open>
      <summary>Manual Stamp &amp; Cash Bill Lookup</summary>
      <div class="adv-body">
        <div class="row" style="grid-template-columns:1fr auto">
          <input id="code" aria-label="8-character Member ID" placeholder="8-char Member ID" maxlength="14" autocapitalize="characters" autocomplete="off">
          <button type="button" class="btn" id="find">Find</button>
        </div>
        <div id="cust"></div>
      </div>
    </details>

    <details class="adv-details">
      <summary>Recent Shift Redemptions</summary>
      <div class="adv-body">
        <div style="display:flex;justify-content:flex-end;margin-bottom:8px">
          <button type="button" class="btn small" id="refreshRedBtn">Refresh</button>
        </div>
        <div id="redemptionsBox" class="muted" style="font-size:13px">No redemptions yet this shift.</div>
      </div>
    </details>
  </div>
</div>
<script defer src="/qrcode.js?v=43"></script><script defer src="/lib.js?v=46"></script><script defer src="/staff.js?v=43"></script><script defer src="/support.js?v=43"></script>
</body></html>`;

export const KADI_POSTER_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Counter QR Poster · Kadi</title><meta name="robots" content="noindex">
<link rel="stylesheet" href="/style.css?v=46">
</head><body>
<div class="noprint" style="text-align:center;padding:12px 16px;display:flex;gap:8px;justify-content:center;align-items:center;flex-wrap:wrap;border-bottom:1px solid var(--line);background:var(--surface)">
  <button type="button" class="btn primary small" id="modeJoin">Loyalty Poster</button>
  <button type="button" class="btn small" id="modeReview">Review Poster</button>
  <input id="tableIn" aria-label="Optional table number" placeholder="Table # (optional)" maxlength="24" style="width:165px">
  <label style="display:inline-flex;align-items:center;gap:6px;margin:0;font-size:12.5px"><input type="checkbox" id="bleedToggle" style="width:auto"> Print bleed</label>
  <button type="button" class="btn brand small" id="dlA5Pdf">Download A5 PDF</button>
  <button type="button" class="btn primary small" id="dlA4Pdf">Download A4 PDF</button>
  <button type="button" class="btn small" id="dlWaPng">WhatsApp Status PNG</button>
  <button type="button" class="btn small" id="print">Print</button>
</div>
<div id="poster"></div>
<script defer src="/qrcode.js?v=43"></script><script defer src="/lib.js?v=46"></script><script defer src="/poster-engine.js?v=43"></script><script defer src="/poster.js?v=43"></script>
</body></html>`;

export const KADI_SW_JS = `const CACHE = "kadi-7star-v4.6-3d-depth";
const ASSET_VER = "43";
const SHELL = [
  "/", "/start", "/dashboard", "/card", "/join", "/review", "/staff", "/poster", "/privacy", "/terms",
  "/style.css?v=46", "/lib.js?v=46", "/qrcode.js?v=" + ASSET_VER,
  "/poster-engine.js?v=" + ASSET_VER, "/index.js?v=46", "/start.js?v=" + ASSET_VER,
  "/dashboard.js?v=45", "/cardpage.js?v=46", "/join.js?v=" + ASSET_VER,
  "/review.js?v=" + ASSET_VER, "/staff.js?v=" + ASSET_VER, "/poster.js?v=" + ASSET_VER, "/support.js?v=" + ASSET_VER,
  "/icon.svg", "/manifest.webmanifest", "/manager-manifest.webmanifest", "/staff-manifest.webmanifest"
];
function shellFor(path) {
  if (path.startsWith("/c/")) return "/card";
  if (path.startsWith("/j/")) return "/join";
  if (path.startsWith("/review/")) return "/review";
  if (path.startsWith("/staff/")) return "/staff";
  if (path.startsWith("/poster/")) return "/poster";
  return path.replace(/\\/$/, "") || "/";
}
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { cache: "reload" })))))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;
  if (url.pathname.length > 20 && /\\/(manifest\\.webmanifest|icon\\.svg)$/.test(url.pathname)) return;

  const isStaticAsset = url.searchParams.has("v") || /\\.(css|js|svg|png|webmanifest)$/.test(url.pathname);
  if (req.mode !== "navigate" && isStaticAsset) {
    const cacheKey = url.pathname + url.search;
    e.respondWith(
      caches.match(cacheKey).then((hit) => {
        if (hit) return hit;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(cacheKey, copy));
          }
          return res;
        }).catch(() => caches.match(url.pathname).then((f) => f || new Response("Offline", { status: 503 })));
      })
    );
    return;
  }

  const key = req.mode === "navigate" ? shellFor(url.pathname) : (url.pathname + url.search);
  e.respondWith(
    caches.match(key).then((cached) => {
      const netFetch = fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(key, copy));
        }
        return res;
      });
      if (cached) {
        e.waitUntil(netFetch.catch(() => {}));
        return cached;
      }
      return netFetch.catch(() => new Response("Offline", { status: 503 }));
    })
  );
});
self.addEventListener("push", (e) => {
  let data = { title: "Kadi Loyalty Update", body: "Open your loyalty card to view your latest reward.", url: "/", tag: "kadi-push" };
  if (e.data) {
    try {
      const parsed = e.data.json();
      if (parsed && typeof parsed === "object") {
        data = {
          title: String(parsed.title || data.title),
          body: String(parsed.body || data.body),
          url: String(parsed.url || "/"),
          tag: String(parsed.tag || "kadi-push"),
        };
      }
    } catch {
      try { data.body = e.data.text() || data.body; } catch {}
    }
  }
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "/icon.svg",
      badge: "/icon.svg",
      tag: data.tag,
      data: { url: data.url },
    })
  );
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const rawDest = (e.notification.data && e.notification.data.url) ? String(e.notification.data.url) : "/";
  let safeHref = self.location.origin + "/";
  try {
    const u = new URL(rawDest, self.location.origin);
    if (u.origin === self.location.origin) safeHref = u.href;
  } catch {}
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const cl of list) {
        if (cl.url === safeHref && "focus" in cl) return cl.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(safeHref);
    })
  );
});`;
