import { formatDeadlineRemaining, formatStoryClockValue } from "./clock.js";
import { sceneActions } from "./scene-actions.js";
import { createCastVoicesUI } from "./cast-voices-ui.js";

const STORY_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-3H4z"/><path d="M20 4h-4a3 3 0 0 0-3 3v14a4 4 0 0 1 4-3h3z"/><path d="M7 8h3M7 12h3M16 8h1M16 12h1"/></svg>';
const STORY_WIDGET_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="sce-widget-book-gradient" x1="5" y1="12" x2="59" y2="53" gradientUnits="userSpaceOnUse">
      <stop stop-color="#a447fb"/><stop offset=".5" stop-color="#5861ff"/><stop offset="1" stop-color="#14b9ec"/>
    </linearGradient>
  </defs>
  <path d="M32 15C23 9 13 8 5 12v40c9-4 18-2 27 5 9-7 18-9 27-5V12c-9-4-18-3-27 3Z" fill="url(#sce-widget-book-gradient)"/>
  <path d="M29 20c-6-4-13-6-20-4v30c7-1 14 1 20 5V20Z" fill="#f0eaff"/>
  <path d="M35 20c6-4 13-6 20-4v30c-7-1-14 1-20 5V20Z" fill="#e0f7ff"/>
  <path d="M32 17v36" stroke="#c9c2ff" stroke-width="2" stroke-linecap="round"/>
  <path d="M43 15v19l4-3 4 3V14c-3-.1-6 .3-8 1Z" fill="#fbbf24"/>
  <path d="m14 25 10 3m-10 5 10 3m-10 5 7 2" stroke="#9071d8" stroke-width="2.8" stroke-linecap="round"/>
  <path d="m40 39 10-3m-10 10 10-3" stroke="#31a9d3" stroke-width="2.8" stroke-linecap="round"/>
</svg>`;
const OUTPUT_OPTIONS = [{ value: "auto", label: "Auto" }, { value: "openai", label: "OpenAI-compatible JSON Schema" }, { value: "openai-responses", label: "OpenAI Responses JSON Schema" }, { value: "anthropic", label: "Anthropic Tool" }, { value: "google", label: "Google JSON Schema" }, { value: "plain", label: "Plain JSON (prompt only)" }];
const SETUP_STAGE_TEXT = { setup: "Preparing setup", reading: "Reading character cards and lore", generating: "Generating profiles and starting state",
  validating: "Validating the response", repairing: "Repairing rejected output", saving: "Saving the initial setup", ready: "Initial setup ready" };

export function setup(ctx) {
  const cleanups = [], mounts = [];
  const pendingActions = new Map();
  const pendingTrackerSettings = new Map();
  let savedTrackerConfig, savedConfigRevision = -1, trackerSaveTimer;
  let activeChatId, followsLocalChat = false, latestStatus = null, showPrivate = false, disposed = false, widget = null, widgetButton = null;
  let connectionOptions = [{ value: "", label: "Active default connection" }], pendingSetup = null, downloadText = null, cleanupToken = null;
  let retrievalConnectionOptions = [{ value: "", label: "Default Decision connection" }];
  let routeGeneration = 0, generationBusy = false, lastPrivateRevision = -1;
  let inlineSetup = null, startupFeedback = "", widgetConfig = null;
  let fillMissingSceneDetails = false, sceneChoiceDirty = false;
  let progressTimer = null, progressReceivedAt = 0;
  const element = (tag, className, text) => { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };
  const button = (root, text, action, primary = false) => { const btn = element("button", `sce-button${primary ? " sce-primary" : ""}`, text); btn.type = "button"; btn.addEventListener("click", action); root.append(btn); return btn; };
  const send = payload => ctx.sendToBackend({ chatId: activeChatId, ...payload });
  const requestStatus = () => send({ type: "story_get_status", includePrivate: showPrivate });
  const removeStyle = ctx.dom.addStyle(`
    .sce-living-settings{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;color:var(--lumiverse-text);font-size:.83rem}
    .sce-living-options>summary{cursor:pointer;font-size:.95rem;font-weight:600;padding-block:4px}
    .sce-living-options>summary::marker{color:var(--lumiverse-primary)}
    .sce-living-columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,255px),1fr));gap:18px 24px;padding-top:14px}
    .sce-living-group{display:flex;flex-direction:column;min-width:0;gap:10px}
    .sce-living-group h3,.sce-living-rows h4{margin:0;font-weight:600;font-size:.95rem}
    .sce-living-group .sce-check{cursor:pointer;line-height:1.4}
    .sce-living-group .sce-check:has(input:disabled){cursor:default;opacity:.55}
    .sce-living-group .sce-queue-size{grid-template-columns:minmax(0,1fr) 4.5em;align-items:center}
    .sce-queue-size select:disabled{opacity:.55}
    .sce-living-group .sce-hint:empty,.sce-living-stage header span:empty{display:none}
    .sce-living-settings>.sce-living-group,.sce-living-settings>.sce-actions{border-top:1px solid var(--lumiverse-border);padding-top:14px}
    .sce-living-settings>.sce-actions{align-items:center;justify-content:space-between}
    .sce-living-rows{display:grid;gap:8px;min-width:0}
    .sce-living-rows h4{font-size:.78rem;color:var(--lumiverse-text-muted)}
    .sce-living-choice{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
    .sce-living-name{display:inline-flex;align-items:center;gap:9px;min-height:30px;max-width:100%;cursor:pointer}
    .sce-living-name strong{min-width:0}
    .sce-living-switch{appearance:none;box-sizing:border-box;display:flex;align-items:center;flex:none;width:34px;height:20px;border:0;border-radius:12px;padding:3px;margin:0;background:var(--lumiverse-text-muted,#737580);cursor:pointer}
    .sce-living-switch:checked{background:var(--lumiverse-primary,#8766cd)}
    .sce-living-switch:before{content:"";width:14px;height:14px;border-radius:50%;background:white;box-shadow:0 1px 3px #0003}
    .sce-living-switch:checked:before{transform:translateX(14px)}
    .sce-living-switch:focus-visible{outline:2px solid var(--lumiverse-primary);outline-offset:3px}
    .sce-living-switch:disabled{cursor:default;opacity:.5}
    .sce-living-person:has(.sce-living-switch:not(:checked)) .sce-living-thumb{opacity:.55}
    @media(prefers-reduced-motion:no-preference){.sce-living-switch:before{transition:transform .15s}}
    .sce-living-choice>.sce-actions{flex-basis:100%;align-items:center}
    .sce-portrait-fields{display:flex;flex-wrap:wrap;align-items:end;gap:8px;flex-basis:100%;min-width:0}
    .sce-portrait-fields>.sce-field{flex:1 1 132px;min-width:0;font-size:.77rem;color:var(--lumiverse-text-muted)}
    .sce-portrait-fields>.sce-field:first-child{flex-basis:196px}
    .sce-living-group:not(:has(.sce-expression-source:not([hidden]))) .sce-dialogue-hint{display:none}
    .sce-portrait-fields:has(.sce-expression-source:not([hidden]))>.sce-field{flex:1 1 44%}
    .sce-portrait-fields:has(.sce-expression-source:not([hidden]))>.sce-field:first-child{flex-basis:max(190px,44%)}
    .sce-portrait-fields select{min-width:0;max-width:100%}
    .sce-living-choice .sce-hint{flex:1 1 140px}
    .sce-living-choice [hidden]{display:none!important}
    .sce-browse-slot{display:inline-flex}.sce-browse-slot>button:disabled{pointer-events:none}
    .sce-saved-portraits,.sce-crop{display:grid;gap:16px;color:var(--lumiverse-text);font-size:.82rem;container-type:inline-size}
    .sce-saved-portraits>.sce-actions{justify-content:flex-end}
    .sce-saved-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,120px),1fr));gap:10px;padding:4px;max-height:min(52vh,480px);overflow:auto}
    .sce-saved-grid:empty{display:none}
    .sce-saved-grid label{position:relative;aspect-ratio:1;cursor:pointer;border-radius:10px;background:var(--lumiverse-bg-elevated)}
    .sce-saved-grid img{position:absolute;width:100%;height:100%;object-fit:contain;border-radius:inherit}
    .sce-saved-grid input{position:absolute;right:8px;bottom:8px;margin:0;width:18px;height:18px;accent-color:var(--lumiverse-primary);cursor:pointer}
    .sce-saved-grid label:has(input:checked){outline:3px solid var(--lumiverse-primary)}
    .sce-saved-grid label:has(input:focus-visible){outline:2px dashed var(--lumiverse-text);outline-offset:2px}
    .sce-crop-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
    .sce-crop-heading .sce-crop-close{flex:none;font-size:1.25rem;line-height:1;min-width:36px}
    .sce-crop-layout{display:grid;grid-template-columns:minmax(0,1fr) 154px;gap:18px}
    .sce-crop-area{display:grid;place-items:center;background:#121318;border-radius:10px;overflow:hidden;min-width:0;grid-template-columns:100%}
    .sce-crop-photo{position:relative;overflow:hidden;user-select:none;touch-action:none;cursor:crosshair;background:#24252b}
    .sce-crop-photo canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
    .sce-crop-box{position:absolute;box-shadow:0 0 0 2000px #060815a8,inset 0 0 0 2px #fff,inset 0 0 0 3px #0006;cursor:move}
    .sce-crop-box:focus-visible{outline:2px solid var(--lumiverse-primary);outline-offset:-5px}
    .sce-crop-box span{position:absolute;width:26px;height:26px;display:grid;place-items:center;cursor:nwse-resize}
    .sce-crop-box span:after{content:"";width:12px;height:12px;background:white;border-radius:3px;box-shadow:0 1px 4px #0008}
    .sce-crop-box [data-corner^=n]{top:-6px}.sce-crop-box [data-corner^=s]{bottom:-6px}
    .sce-crop-box [data-corner$=w]{left:-6px}.sce-crop-box [data-corner$=e]{right:-6px}
    .sce-crop-box [data-corner=ne],.sce-crop-box [data-corner=sw]{cursor:nesw-resize}
    .sce-crop-tools{display:flex;flex-direction:column;gap:10px;align-self:start}
    .sce-crop-tools canvas{width:100%;border-radius:10px}
    .sce-crop-tools input{accent-color:var(--lumiverse-primary);margin:0;width:100%}
    .sce-crop>.sce-hint:empty{display:none}
    .sce-crop>.sce-actions>button:first-child{margin-right:auto}
    @container (max-width:470px){
      .sce-crop-layout{grid-template-columns:minmax(0,1fr);gap:12px}
      .sce-crop-tools{display:grid;grid-template-columns:96px minmax(0,1fr);gap:4px 12px;align-items:center}
      .sce-crop-tools canvas{grid-column:1;grid-row:1/4}
    }
    .sce-living-person{display:grid;grid-template-columns:54px minmax(0,1fr);align-items:start;gap:12px;padding-block:10px;border-top:1px solid var(--lumiverse-border);font-size:.8rem;overflow-wrap:anywhere}
    .sce-living-thumb{width:54px;aspect-ratio:1;display:grid;place-items:center;overflow:hidden;border-radius:12px;background:var(--lumiverse-bg-elevated);border:1px solid var(--lumiverse-border);color:var(--lumiverse-text-muted);font-size:1.2rem}
    .sce-living-thumb img{width:100%;height:54px;object-fit:cover}
    .sce-living-stage{box-sizing:border-box;display:flex;flex-direction:column;height:100%;width:100%;padding:0 6px 6px;background:var(--lumiverse-bg,#191c23);color:var(--lumiverse-text,#eee);border:1px solid var(--lumiverse-border,#353848);box-shadow:0 6px 24px #0003;border-radius:16px;overflow:hidden;font-size:.8rem}
    .sce-living-stage header{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;align-content:center;flex:0 0 50px;padding:0 2px;column-gap:3px;cursor:grab}
    .sce-living-title{display:flex;align-items:center;min-width:0;gap:2px}
    .sce-living-gear{display:grid;place-items:center;flex:none;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--lumiverse-text-muted,#aab1c0);cursor:pointer}
    .sce-living-gear:hover,.sce-living-gear:focus-visible{background:var(--lumiverse-fill-subtle,#8882);color:var(--lumiverse-primary,#a78bfa)}
    .sce-living-gear:focus-visible{outline:2px solid currentColor;outline-offset:-2px}
    .sce-living-stage header strong{font-size:.75rem;font-weight:600}
    .sce-living-stage header strong,.sce-living-messages span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .sce-living-stage header .sce-button{padding:3px 4px;font-size:.68rem;line-height:1.3;white-space:nowrap}
    .sce-living-messages{grid-column:1/-1;display:flex;gap:6px;min-width:0;font-size:.72rem;line-height:18px;color:var(--lumiverse-text-muted)}
    .sce-living-gallery{overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:3px;min-height:0}
    .sce-living-gallery figure{margin:0;position:relative;isolation:isolate;aspect-ratio:1;border-radius:11px;overflow:hidden;background:#22242c}
    .sce-living-stage:not(.sce-living-one) figure+figure{margin-top:8px}
    .sce-living-gallery img,.sce-living-gallery video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none}
    .sce-living-stage [hidden]{display:none}
    .sce-living-gallery figcaption{position:absolute;bottom:0;left:0;right:0;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:5px;padding:26px 10px 9px;background:linear-gradient(transparent,#080810e6);color:white}
    .sce-living-gallery strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .sce-living-gallery small{font-size:.7rem;color:#ddd}
    .sce-living-stage:not(.sce-living-no-highlight) figure[data-speaking]{outline:2px solid #73dfc4}
    .sce-living-stage:not(.sce-living-no-highlight) figure[data-speaking] small{color:#8ffadd;font-weight:600}
    .sce-living-no-names figcaption strong,.sce-living-no-highlight figcaption small,.sce-living-no-names.sce-living-no-highlight figcaption{display:none}
    .sce-cast-fields{border:0;padding:0;margin:0;display:grid;gap:10px;min-width:0}.sce-cast-fields:disabled{opacity:.58}
    .sce-cast-settings,.sce-cast-library-inline{border:1px solid var(--lumiverse-border);border-radius:9px;padding:9px}
    .sce-cast-library{display:grid;gap:12px;color:var(--lumiverse-text)}.sce-cast-library-inline{display:grid;gap:9px}
    .sce-cast-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.sce-cast-tools>.sce-control{width:auto;flex:1 1 150px;min-width:0}
    .sce-library-files>.sce-hint{flex:1 1 150px}.sce-library-review{display:grid;gap:12px;font-size:.8rem;overflow-wrap:anywhere;min-width:0}
    .sce-library-review dl{margin:0}.sce-library-review ul{max-height:130px;overflow:auto;padding-left:20px}.sce-library-review .sce-actions{justify-content:flex-end}
    .sce-cast-sample{align-items:flex-end}.sce-cast-sample>.sce-field{flex:1 1 210px;min-width:0}.sce-cast-sample textarea{box-sizing:border-box;block-size:3.5em;resize:none;overflow-y:auto}
    .sce-cast-groups{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.sce-cast-group{min-width:0;overflow:hidden;border:1px solid var(--lumiverse-border);border-radius:9px}.sce-cast-group:last-child{grid-column:1/-1}
    .sce-cast-group-header{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;border-bottom:1px solid var(--lumiverse-border);background:var(--lumiverse-bg-elevated,var(--lumiverse-bg))}.sce-cast-group-header h4{margin:0;font-size:.78rem;font-weight:600}
    .sce-cast-scroll{display:grid;align-content:start;gap:6px;padding:7px;block-size:clamp(92px,27vh,210px);overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable}.sce-cast-group:last-child .sce-cast-scroll{block-size:clamp(80px,20vh,145px)}
    .sce-cast-voice{display:flex;align-items:center;gap:6px;padding:6px 7px;border:1px solid var(--lumiverse-border);border-radius:8px}.sce-cast-voice>div{flex:1;min-width:0;overflow-wrap:anywhere}.sce-cast-voice small{display:block}
    .sce-cast-library .sce-cast-preview-button{display:grid;place-items:center;box-sizing:border-box;flex:0 0 30px;inline-size:30px;block-size:30px;padding:0}
    .sce-cast-preview-button svg{grid-area:1/1;width:16px;height:16px}.sce-cast-preview-button:not([data-sce-preview-playing]) .sce-cast-stop-icon,.sce-cast-preview-button[data-sce-preview-playing] .sce-cast-speaker-icon,.sce-cast-preview-button[data-sce-preview-inactive]{visibility:hidden}
    .sce-cast-preview-feedback{display:grid;grid-template-columns:minmax(0,1fr) 30px;grid-template-rows:minmax(0,1fr);align-items:center;gap:8px;block-size:30px}.sce-cast-preview-feedback>.sce-hint{min-width:0;max-block-size:100%;overflow-y:auto}
    .sce-cast-enable{display:grid;place-items:center;flex:0 0 24px;block-size:30px;cursor:pointer}.sce-cast-checkbox{appearance:auto;width:15px;height:15px;margin:0;accent-color:var(--lumiverse-primary)}
    .sce-cast-profile{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;align-items:center;font-size:.78rem}.sce-cast-playback-notice{font-size:.76rem;color:var(--lumiverse-warning,#c89b62)}
    .sce-cast-playback-notice[data-sce-decision-summary]{color:var(--lumiverse-text-muted,inherit)}
    @media(max-width:560px){.sce-cast-groups{grid-template-columns:minmax(0,1fr)}.sce-cast-scroll{block-size:clamp(88px,17vh,135px)}}
    button[data-sce-cast-playing]{position:relative}button[data-sce-cast-playing] svg{visibility:hidden}button[data-sce-cast-playing]:after{content:"";position:absolute;left:50%;top:50%;width:10px;height:10px;transform:translate(-50%,-50%);background:currentColor;border-radius:2px;pointer-events:none}
    .sce-panel{display:grid;gap:16px;color:var(--lumiverse-text);font-size:.85rem}
    .sce-section{display:grid;gap:10px;border-bottom:1px solid var(--lumiverse-border);padding-bottom:14px}
    .sce-heading{font-size:.86rem;font-weight:600;margin:0}.sce-status-row{display:flex;justify-content:space-between;gap:10px}
    .sce-hint{font-size:.73rem;line-height:1.5;color:var(--lumiverse-text-muted);overflow-wrap:anywhere}
    .sce-field{display:grid;gap:6px}.sce-field>label{font-size:.78rem;font-weight:500}.sce-actions{display:flex;gap:8px;flex-wrap:wrap}
    .sce-button{border:1px solid var(--lumiverse-border);border-radius:8px;background:var(--lumiverse-bg-elevated,var(--lumiverse-bg));color:var(--lumiverse-text);padding:8px 10px;cursor:pointer;font:inherit;font-size:.76rem}
    .sce-button:hover:not(:disabled){border-color:var(--lumiverse-primary)}.sce-button:disabled{opacity:.45;cursor:default}.sce-button[aria-busy="true"]{cursor:wait}.sce-primary{background:var(--lumiverse-primary);color:var(--lumiverse-text-on-primary,#fff)}
    .sce-control{box-sizing:border-box;width:100%;background:var(--lumiverse-bg);border:1px solid var(--lumiverse-border);border-radius:7px;color:var(--lumiverse-text);padding:8px;font:inherit}
    .sce-details>summary{cursor:pointer;font-weight:500;font-size:.8rem}.sce-details-body{display:grid;gap:12px;padding-top:12px}
    .sce-check{display:flex;align-items:center;gap:8px}.sce-toggle{display:flex;align-items:center;justify-content:space-between;gap:12px}.sce-record{border:1px solid var(--lumiverse-border);border-radius:9px;padding:12px;display:grid;gap:7px}
    .sce-record h4{margin:0;font-size:.8rem}.sce-row{display:grid;grid-template-columns:100px 1fr;gap:8px;font-size:.76rem;line-height:1.5;overflow-wrap:anywhere}.sce-row dt{color:var(--lumiverse-text-muted)}.sce-row dd{margin:0;white-space:pre-wrap}
    .sce-record-details>summary{cursor:pointer;font-weight:600;font-size:.8rem;overflow-wrap:anywhere}.sce-record-details>summary::marker{color:var(--lumiverse-primary)}
    .sce-record-fields,.sce-delete-confirmation{display:grid;gap:7px;padding-top:7px}.sce-delete-confirmation[hidden],.sce-snapshot-feedback:empty{display:none}
    .sce-snapshot-delete{justify-self:start;color:var(--lumiverse-danger,var(--lumiverse-text))}
    .sce-json{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;font-size:.72rem;line-height:1.5;max-height:550px;overflow:auto}
    .sce-notice{color:var(--lumiverse-warning,#c89b62)}
    .sce-widget{display:grid;place-items:center;width:100%;height:100%;padding:0;border:0;border-radius:10px;background:transparent;cursor:pointer;position:relative;transition:transform .18s ease;--sce-widget-status:#f59e0b}
    .sce-widget:hover{transform:scale(1.08)}.sce-widget:focus-visible{outline:2px solid var(--lumiverse-primary,#7869c7);outline-offset:2px}
    .sce-widget svg{display:block;width:32px;height:32px;flex-shrink:0}
    .sce-widget:after{content:"";position:absolute;right:4px;bottom:4px;box-sizing:border-box;width:11px;height:11px;border:2px solid var(--lumiverse-bg,#191c23);border-radius:50%;background:var(--sce-widget-status);pointer-events:none}
    .sce-widget[data-state="active"]{--sce-widget-status:#10b981}.sce-widget[data-state="processing"]{--sce-widget-status:#22d3ee}
    .sce-widget[data-state="processing"]:after{animation:sce-pulse 1.6s ease-in-out infinite}
    .sce-widget[data-state="attention"]{--sce-widget-status:#f43f5e}.sce-widget[data-state="attention"]:after{content:"!";display:grid;place-items:center;width:14px;height:14px;color:#fff;font:700 9px/1 system-ui}
    @keyframes sce-pulse{50%{opacity:.45}}@media(prefers-reduced-motion:reduce){.sce-widget{transition:none!important}.sce-widget:after{animation:none!important}}
    .sce-panel [hidden],.sce-inline-setup [hidden]{display:none!important}
    .sce-inline-setup{display:grid;gap:12px;margin-top:14px;padding:16px 0 4px;border-top:1px solid var(--lumiverse-border)}.sce-inline-setup .sce-actions{align-items:start;gap:16px}.sce-inline-setup .sce-button{white-space:normal}
    .sce-setup-choice{display:grid;gap:6px;flex:1 1 200px;justify-items:center;text-align:center}.sce-setup-choice .sce-button{justify-self:center}.sce-setup-choice .sce-hint{max-width:27ch}
    .sce-scene-options{display:grid;gap:6px;font-size:.76rem}.sce-scene-options input{accent-color:var(--lumiverse-primary)}.sce-setup-choice .sce-scene-options{margin-top:6px;justify-items:center}.sce-setup-choice .sce-check{text-align:left}
    .sce-setup-progress{display:grid;gap:7px;padding:12px;border:1px solid var(--lumiverse-border);border-left:3px solid var(--lumiverse-primary);border-radius:8px;text-align:left;font-size:.78rem}.sce-setup-progress[data-status="failed"]{border-left-color:var(--lumiverse-warning,#c89b62)}.sce-setup-progress[data-status="ready"]{border-left-color:var(--lumiverse-success,#10b981)}
    .sce-inline-setup .sce-setup-progress[data-status="profile"]{border-color:var(--lumiverse-success,#10b981);background:rgba(16,185,129,.08);background:color-mix(in srgb,var(--lumiverse-success,#10b981) 10%,transparent)}.sce-inline-setup .sce-setup-progress[data-status="paused"]{border-left-color:var(--lumiverse-border)}
    .sce-progress-row{display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap}.sce-progress-error{margin:8px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.72rem;line-height:1.5;max-height:220px;overflow:auto}.sce-setup-progress summary{cursor:pointer;font-size:.76rem}
  `);
  cleanups.push(removeStyle);
  const tab = ctx.ui.registerDrawerTab({ id: "story-continuity", title: "Story Continuity Engine", shortName: "Story Continuity", headerTitle: "Story Continuity",
    description: "Character and world continuity for generic cards", keywords: ["story", "continuity", "NPC", "profile", "world"], iconSvg: STORY_ICON });
  cleanups.push(() => tab.destroy());
  const panel = element("div", "sce-panel"); tab.root.append(panel);
  const section = title => { const root = element("section", "sce-section"); root.append(element("h3", "sce-heading", title)); panel.append(root); return root; };
  const statusSection = section("Story Continuity");
  const statusRow = element("div", "sce-status-row"), statusText = element("div", "", "Checking continuity…"), badgeSlot = element("div");
  const revisionText = element("div", "sce-hint"), cardNotice = element("div", "sce-hint sce-notice");
  cardNotice.hidden = true; statusRow.append(statusText, badgeSlot); statusSection.append(statusRow, revisionText, cardNotice);
  const setupSection = section("Saved setup"), setupActions = element("div", "sce-actions"), setupFeedback = element("div", "sce-hint", "Save the original starting state and private profiles as a reusable JSON file.");
  setupFeedback.setAttribute("aria-live", "polite"); setupSection.append(setupActions, setupFeedback);
  function setupProgressView() {
    const root = element("div", "sce-setup-progress"), row = element("div", "sce-progress-row"), label = element("span"), elapsed = element("span", "sce-hint");
    label.setAttribute("role", "status"); label.setAttribute("aria-live", "polite"); elapsed.setAttribute("aria-label", "Elapsed setup time");
    const details = element("details"), error = element("pre", "sce-progress-error");
    details.append(element("summary", "", "Show error details"), error); row.append(label, elapsed); root.append(row, details); root.hidden = true;
    return { root, label, elapsed, details, error, run: null };
  }
  const drawerProgress = setupProgressView(); setupSection.append(drawerProgress.root);
  function renderSetupProgress() {
    const progress = latestStatus?.setupProgress;
    for (const view of [drawerProgress, inlineSetup?.progress].filter(Boolean)) {
      const inlinePaused = view === inlineSetup?.progress && (progress?.status === "failed" || !progress && latestStatus?.code === "degraded");
      if (inlinePaused) {
        const profiles = latestStatus?.setupPreview?.snapshot?.characters?.length ?? 0;
        view.root.hidden = !activeChatId;
        view.root.dataset.status = profiles ? "profile" : "paused";
        view.label.textContent = profiles ? `Character profile${profiles === 1 ? "" : "s"} created. Complete setup in Story Continuity.` : "Setup paused. Open Story Continuity when ready.";
        view.elapsed.hidden = true; view.elapsed.textContent = "";
        view.details.hidden = true; view.details.open = false; view.error.textContent = "";
        continue;
      }
      view.root.hidden = !progress || !activeChatId;
      view.elapsed.hidden = false;
      if (!progress) continue;
      const label = progress.stage === "validating" && progress.attempt === 2 ? "Validating repaired response" : SETUP_STAGE_TEXT[progress.stage] ?? SETUP_STAGE_TEXT.setup;
      view.label.textContent = progress.status === "failed" ? `Failed while ${label.toLowerCase()}` : progress.status === "ready" ? SETUP_STAGE_TEXT.ready : `${label}…`;
      view.root.dataset.status = progress.status;
      if (view.run !== progress.startedAt || progress.status !== "failed") view.details.open = false;
      view.run = progress.startedAt;
      view.details.hidden = progress.status !== "failed" || !progress.error;
      view.error.textContent = progress.status === "failed" ? progress.error ?? "" : "";
    }
    renderSetupElapsed();
  }
  function renderSetupElapsed() {
    const progress = latestStatus?.setupProgress;
    if (!progress) return;
    const seconds = Math.floor(Math.max(0, (progress.elapsedMs ?? 0) + (progress.status === "running" ? Date.now() - progressReceivedAt : 0)) / 1000);
    const duration = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
    const text = !progress.startedAt ? "Elapsed time unavailable" : progress.status === "running" ? `${duration} elapsed`
      : progress.status === "ready" ? `Completed in ${duration}` : progress.interrupted ? `Last update after ${duration}` : `Stopped after ${duration}`;
    for (const view of [drawerProgress, inlineSetup?.progress].filter(Boolean)) if (!view.elapsed.hidden) view.elapsed.textContent = text;
  }
  function stopProgressTimer() { if (progressTimer !== null) clearInterval(progressTimer); progressTimer = null; }
  function syncProgressTimer() {
    stopProgressTimer();
    if (latestStatus?.setupProgress?.status === "running") progressTimer = setInterval(renderSetupElapsed, 1000);
  }
  cleanups.push(stopProgressTimer);
  const settings = section("Tracker settings"), settingsHint = element("div", "sce-hint", "Choose a saved setup or create one from the card, then track completed story turns."); settings.append(settingsHint);
  const advanced = element("details", "sce-details"), advancedBody = element("div", "sce-details-body");
  advanced.append(element("summary", "", "Advanced settings"), advancedBody);
  const field = (root, label, hint) => { const row = element("div", "sce-field"), slot = element("div"); row.append(element("label", "", label), slot); if (hint) row.append(element("div", "sce-hint", hint)); root.append(row); return slot; };
  const native = ["mountSelect", "mountSwitch", "mountCheckbox", "mountNumericInput", "mountBadge"].every(method => typeof ctx.components?.[method] === "function");
  function control(kind, root, label, value, props, onChange) {
    const slot = field(root, label, props.hint);
    if (kind === "switch") slot.parentElement.classList.add("sce-toggle");
    if (native) {
      const method = { switch: "mountSwitch", checkbox: "mountCheckbox", select: "mountSelect", number: "mountNumericInput" }[kind];
      const handle = ctx.components[method](slot, { ...props, ...(kind === "switch" || kind === "checkbox" ? { checked: value } : { value }), ariaLabel: label, onChange });
      mounts.push(handle);
      return { get: () => handle.getValue(), set: next => handle.update(kind === "switch" || kind === "checkbox" ? { checked: next } : { value: next }), options: next => handle.update({ options: next }), disable: next => handle.update({ disabled: next }) };
    }
    const input = element(kind === "select" ? "select" : "input", kind === "switch" || kind === "checkbox" ? "" : "sce-control");
    input.setAttribute("aria-label", label);
    if (kind !== "select") input.type = kind === "number" ? "number" : "checkbox";
    if (props.min !== undefined) input.min = props.min;
    if (props.max !== undefined) input.max = props.max;
    if (props.step !== undefined) input.step = props.step;
    const options = entries => { input.replaceChildren(); for (const entry of entries) { const option = element("option", "", entry.label); option.value = entry.value; input.append(option); } };
    if (kind === "select") options(props.options ?? []);
    const set = next => { if (kind === "switch" || kind === "checkbox") input.checked = next; else input.value = next; };
    set(value); input.addEventListener("change", () => onChange(kind === "switch" || kind === "checkbox" ? input.checked : kind === "number" ? input.valueAsNumber : input.value)); slot.append(input);
    return { get: () => kind === "switch" || kind === "checkbox" ? input.checked : kind === "number" ? Number(input.value) : input.value, set, options, disable: next => { input.disabled = next; } };
  }
  const editTrackerSetting = field => value => saveTrackerSetting(field, value);
  const editTrackerNumber = (field, multiplier = 1) => value => {
    if (value === null || value === "" || !Number.isFinite(Number(value))) { renderTrackerSettings(); return; }
    saveTrackerSetting(field, Number(value) * multiplier, true);
  };
  const enabled = control("switch", settings, "Tracking enabled", true, {}, editTrackerSetting("enabled"));
  const widgetPreference = control("switch", settings, "Show Widget", true, {}, editTrackerSetting("showStatusWidget"));
  const connectionSettings = element("details", "sce-details"), connectionBody = element("div", "sce-details-body");
  connectionSettings.append(element("summary", "", "Connection settings"), connectionBody); settings.append(connectionSettings);
  const connection = control("select", connectionBody, "Tracker connection", "", { options: connectionOptions }, editTrackerSetting("connectionId"));
  const connectionHint = element("div", "sce-hint"); connectionBody.append(connectionHint);
  const effectiveMode = element("div", "sce-hint"), trackingHint = element("div", "sce-hint"); connectionBody.append(effectiveMode);
  const retrievalMode = control("select", connectionBody, "Context retrieval", "local", { options: [
    { value: "local", label: "Local selection" }, { value: "jev", label: "Jev-assisted selection" }],
    hint: "Jev can add relevant saved context for chat and tracking. Private knowledge, beliefs and motivations remain attributed to their characters." }, editTrackerSetting("retrievalMode"));
  const retrievalConnection = control("select", connectionBody, "Retrieval Decision connection", "", { options: retrievalConnectionOptions }, editTrackerSetting("retrievalConnectionId"));
  const retrievalHint = element("div", "sce-hint"), retrievalStatus = element("div", "sce-hint"); connectionBody.append(retrievalHint, retrievalStatus);
  settings.append(trackingHint);
  const savedRetrievalOptions = value => value && !retrievalConnectionOptions.some(entry => entry.value === value)
    ? [...retrievalConnectionOptions, { value, label: "Unavailable saved Decision connection" }] : retrievalConnectionOptions;
  const output = control("select", advancedBody, "Structured output mode", "auto", { options: OUTPUT_OPTIONS }, editTrackerSetting("outputMode"));
  const tokens = control("number", advancedBody, "Maximum tracker output tokens", 16384, { min: 400, max: 32768, step: 100, integer: true }, editTrackerNumber("maxTokens"));
  const timeout = control("number", advancedBody, "Tracker timeout in seconds", 300, { min: 5, max: 300, step: 5, integer: true }, editTrackerNumber("timeoutMs", 1000));
  const trackerSaveStatus = element("div", "sce-hint");
  trackerSaveStatus.setAttribute("role", "status");
  settings.append(advanced, trackerSaveStatus);

  function renderTrackerSettings(config, revision = savedConfigRevision) {
    if (config && revision >= savedConfigRevision) {
      savedConfigRevision = revision;
      savedTrackerConfig = config;
    }
    const visible = { ...savedTrackerConfig };
    for (const [field, { value }] of pendingTrackerSettings) visible[field] = value;
    if (savedTrackerConfig) {
      enabled.set(visible.enabled); widgetPreference.set(visible.showStatusWidget);
      output.set(visible.outputMode); tokens.set(visible.maxTokens); timeout.set(visible.timeoutMs / 1000);
      connection.options(connectionOptions); connection.set(visible.connectionId);
      retrievalMode.set(visible.retrievalMode ?? "local");
      const decision = visible.retrievalConnectionId ?? "";
      retrievalConnection.options(savedRetrievalOptions(decision)); retrievalConnection.set(decision);
    }
    widgetConfig = visible;
    updateWidget({ chatId: activeChatId, code: "loading", text: "Loading chat continuity…", ...latestStatus, config: widgetConfig });
  }

  function finishTrackerSave(payload) {
    const fields = [...pendingTrackerSettings].filter(([, edit]) => edit.requestId === payload.requestId && payload.requestId);
    if (!fields.length && payload.type !== "story_config_saved") return false;
    for (const [field] of fields) pendingTrackerSettings.delete(field);
    if (payload.ok === false) trackerSaveStatus.textContent = `Could not save tracker settings. ${payload.message}`;
    else if (!pendingTrackerSettings.size && trackerSaveStatus.textContent === "Saving tracker settings…") trackerSaveStatus.textContent = "Tracker settings saved.";
    renderTrackerSettings(payload.config, payload.configRevision);
    return true;
  }

  function flushTrackerSettings() {
    clearTimeout(trackerSaveTimer);
    const unsent = [...pendingTrackerSettings].filter(([, edit]) => !edit.requestId);
    if (!unsent.length) return;
    const id = requestId();
    const config = {};
    for (const [field, edit] of unsent) {
      config[field] = edit.value;
      edit.requestId = id;
    }
    try { send({ type: "story_save_config", requestId: id, config, includePrivate: showPrivate }); }
    catch (error) { finishTrackerSave({ requestId: id, ok: false, message: error.message }); }
  }

  function saveTrackerSetting(field, value, delay = false) {
    const previous = pendingTrackerSettings.get(field);
    if ((previous ? previous.value : savedTrackerConfig?.[field]) === value) return;
    pendingTrackerSettings.set(field, { value });
    trackerSaveStatus.textContent = "Saving tracker settings…";
    if (field === "showStatusWidget") renderTrackerSettings();
    clearTimeout(trackerSaveTimer);
    if (delay) trackerSaveTimer = setTimeout(flushTrackerSettings, 350);
    else flushTrackerSettings();
  }
  let badge;
  if (native) { badge = ctx.components.mountBadge(badgeSlot, { text: "Checking", color: "neutral", size: "pill" }); mounts.push(badge); }
  else { const text = element("span", "sce-hint", "Checking"); badgeSlot.append(text); badge = { update: props => { text.textContent = props.text; } }; }

  const castVoices = createCastVoicesUI(ctx, section("Cast Voices"), { element, control, button, requestStatus, requestId, downloadJson });
  cleanups.push(() => castVoices.destroy());
  const snapshotSection = section("Continuity snapshot"), snapshotContent = element("div", "sce-field"), previewNotice = element("div", "sce-hint");
  const snapshotFeedback = element("div", "sce-hint sce-snapshot-feedback"); snapshotFeedback.setAttribute("role", "status");
  previewNotice.hidden = true; snapshotSection.append(previewNotice, snapshotFeedback, snapshotContent);
  const actionSection = section("Actions"), actions = element("div", "sce-actions"), feedback = element("div", "sce-hint"); feedback.setAttribute("aria-live", "polite"); actionSection.append(actions, feedback);
  const privateDetails = element("details", "sce-details"), privateBody = element("div", "sce-details-body"), privateText = element("pre", "sce-json", "Private state is hidden.");
  const diagnosticDetails = element("details", "sce-details"), diagnosticText = element("pre", "sce-json");
  let privateDiagnosticKey = "";
  diagnosticDetails.append(element("summary", "", "Tracker diagnostics and response excerpt"), diagnosticText); diagnosticDetails.hidden = true;
  privateDetails.append(element("summary", "", "Private tracker state"), privateBody); panel.append(privateDetails);
  control("checkbox", privateBody, "Show Private Tracker State", false, { label: "Show private tracker state" }, value => {
    showPrivate = Boolean(value); lastPrivateRevision = -1; privateDiagnosticKey = "";
    diagnosticText.textContent = ""; diagnosticDetails.hidden = !showPrivate;
    privateText.textContent = showPrivate ? "Loading private state…" : "Private state is hidden."; requestStatus();
  }); privateBody.append(privateText, diagnosticDetails);
  const actionReply = { story_get_connections: "story_connections",
    story_get_retrieval_connections: "story_retrieval_connections", story_scan_cleanup: "story_cleanup_scan" };
  function actionButton(label, pendingText, buildRequests, { chatScoped = false, root = actions, feedbackTarget = feedback } = {}) {
    const control = button(root, label, () => {
      if (control.disabled) return;
      if (chatScoped) flushTrackerSettings();
      const id = requestId(), requests = buildRequests();
      pendingActions.set(id, { control, feedbackTarget, chatId: chatScoped ? activeChatId : undefined,
        replies: new Set(requests.map(request => actionReply[request.type] ?? "story_action_result")) });
      feedbackTarget.textContent = pendingText; updateButtons();
      try { for (const request of requests) send({ ...request, requestId: id }); }
      catch (error) { pendingActions.delete(id); feedbackTarget.textContent = error.message; updateButtons(); }
    });
    return control;
  }
  const trackingAction = (label, pendingText, type) => actionButton(label, pendingText, () => [{ type, includePrivate: showPrivate }], { chatScoped: true });
  actionButton("Refresh Connections", "Refreshing connections…", () => [{ type: "story_get_connections" }, { type: "story_get_retrieval_connections" }]);
  const reprocess = trackingAction("Reprocess Latest Turn", "Reprocessing latest turn…", "story_reprocess");
  const retryPartial = trackingAction("Retry Incomplete Tracking", "Retrying incomplete tracking; later turns may be replayed…", "story_retry_partial");
  retryPartial.hidden = true;
  const refreshCards = trackingAction("Refresh Card Profiles", "Refreshing profiles and reconciling selected history…", "story_refresh_cards");
  const fillIdentity = trackingAction("Fill Missing Age / Gender", "Extracting missing age and gender from saved cards…", "story_fill_identity");
  const cleanupLabel = "Clean Unused Tracking Files";
  const cleanupButton = actionButton(cleanupLabel, "Checking unused tracking files…", () => {
    const request = cleanupToken ? { type: "story_cleanup_unused", token: cleanupToken } : { type: "story_scan_cleanup" };
    cleanupToken = null; cleanupButton.textContent = cleanupLabel;
    return [request];
  });
  function downloadJson(filename, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename;
    try { document.body.append(anchor); anchor.click(); }
    finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  const download = button(setupSection, "Download JSON File", () => {
    if (downloadText) downloadJson("story-continuity-initial-setup.json", downloadText);
  }, true); download.hidden = true;
  const createButton = button(setupActions, "Create From Character Card", createFromCard, true);
  const importButton = button(setupActions, "Import Setup — Choose File", chooseImport);
  function sceneOptions() {
    const root = element("div", "sce-scene-options"), label = element("label", "sce-check"), input = element("input");
    input.type = "checkbox"; input.setAttribute("aria-label", "Fill missing scene details");
    input.checked = fillMissingSceneDetails;
    input.addEventListener("change", () => { fillMissingSceneDetails = input.checked; sceneChoiceDirty = true; updateButtons(); });
    label.append(input, element("span", "", "Fill missing scene details"));
    root.append(element("div", "sce-hint", "Auto-fill missing date, time, weather, and outfits."), label,
      element("div", "sce-hint", "Minor grooming, atmosphere, and mild mood."));
    return { root, input };
  }
  const drawerSceneOptions = sceneOptions(); setupSection.insertBefore(drawerSceneOptions.root, setupFeedback);
  function requestId() {
    if (ctx.uuid?.v4) return ctx.uuid.v4();
    // Older hosts only need an opaque ID to match the backend reply.
    return crypto.getRandomValues(new Uint32Array(4)).join("-");
  }
  function createFromCard() {
    flushTrackerSettings();
    if (pendingSetup || !latestStatus?.canCreate || generationBusy) return;
    pendingSetup = { id: requestId(), kind: "create", chatId: activeChatId, route: routeGeneration };
    startupFeedback = setupFeedback.textContent = "Generating initial profiles and story state…";
    updateButtons();
    send({ type: "story_create_setup", requestId: pendingSetup.id, includePrivate: showPrivate, fillMissingSceneDetails });
  }
  async function chooseImport() {
    if (pendingSetup || !latestStatus?.canImport || generationBusy) return;
    const route = routeGeneration, chatId = activeChatId;
    const operation = { id: requestId(), kind: "import", chatId, route };
    pendingSetup = operation;
    startupFeedback = setupFeedback.textContent = "Choose a saved story setup…"; updateButtons();
    try {
      const files = await ctx.uploads.pickFile({ accept: [".json", "application/json"], multiple: false, maxSizeBytes: 256 * 1024 });
      if (disposed || route !== routeGeneration || chatId !== activeChatId) return;
      if (!files?.length) {
        pendingSetup = null; startupFeedback = setupFeedback.textContent = "No file selected. Choose either setup option when ready."; updateButtons(); return;
      }
      const fileText = new TextDecoder().decode(files[0].bytes);
      send({ type: "story_import_setup", requestId: pendingSetup.id, fileText }); updateButtons();
    } catch (error) {
      if (!disposed && route === routeGeneration && pendingSetup === operation) {
        pendingSetup = null; setupFeedback.textContent = error.name === "AbortError" ? "Import canceled." : error.message;
        startupFeedback = error.name === "AbortError" ? "Import canceled. Choose either option when ready." : "Could not open the file. Open Story Continuity for details.";
        updateButtons();
      }
    }
  }
  const exportButton = button(setupActions, "Export Initial Setup", () => {
    if (pendingSetup) return;
    downloadText = null; download.hidden = true;
    // Open Save As in the original click to retain browser user activation.
    let picker = null;
    if (window.isSecureContext && typeof window.showSaveFilePicker === "function") {
      picker = window.showSaveFilePicker({ suggestedName: "story-continuity-initial-setup.json", types: [{ description: "Story setup", accept: { "application/json": [".json"] } }] });
      picker.catch(() => undefined);
    }
    pendingSetup = { id: requestId(), chatId: activeChatId, route: routeGeneration, picker };
    send({ type: "story_export_setup", requestId: pendingSetup.id }); setupFeedback.textContent = "Preparing original starting state…"; updateButtons();
  });
  const beginButton = button(setupActions, "Begin Story", () => send({ type: "story_begin" }), true); beginButton.hidden = true;
  function updateButtons() {
    const retry = latestStatus?.setupProgress?.status === "failed";
    createButton.textContent = retry ? "Retry Setup" : "Create From Character Card";
    importButton.disabled = Boolean(pendingSetup) || generationBusy || !latestStatus?.canImport;
    createButton.hidden = !latestStatus?.canCreate && pendingSetup?.kind !== "create";
    createButton.disabled = Boolean(pendingSetup) || generationBusy || !latestStatus?.canCreate;
    drawerSceneOptions.root.hidden = createButton.hidden || Boolean(latestStatus?.snapshot);
    drawerSceneOptions.input.checked = fillMissingSceneDetails; drawerSceneOptions.input.disabled = createButton.disabled;
    exportButton.disabled = Boolean(pendingSetup) || !latestStatus?.canExport;
    beginButton.hidden = !latestStatus?.canBegin;
    beginButton.disabled = Boolean(pendingSetup) || generationBusy;
    retryPartial.hidden = !latestStatus?.partialUpdates?.length;
    const activeActions = [...pendingActions.values()].filter(pending => pending.chatId === undefined || pending.chatId === activeChatId);
    const busyActions = new Set(activeActions.map(pending => pending.control));
    const chatBusy = !activeChatId || latestStatus?.processing || generationBusy || activeActions.some(pending => pending.chatId === activeChatId);
    for (const control of actions.querySelectorAll("button")) {
      const busy = busyActions.has(control);
      control.disabled = busy || (control === retryPartial ? chatBusy
        : [reprocess, refreshCards, fillIdentity].includes(control) && (chatBusy || !latestStatus?.snapshot));
      if (busy) control.setAttribute("aria-busy", "true"); else control.removeAttribute("aria-busy");
    }
    for (const control of snapshotContent.querySelectorAll("[data-snapshot-delete]")) control.disabled = chatBusy;
    if (inlineSetup) {
      inlineSetup.create.textContent = createButton.textContent;
      inlineSetup.create.disabled = createButton.disabled; inlineSetup.import.disabled = importButton.disabled;
      inlineSetup.sceneOptions.input.checked = fillMissingSceneDetails; inlineSetup.sceneOptions.input.disabled = createButton.disabled;
      inlineSetup.feedback.textContent = latestStatus?.setupProgress || latestStatus?.code === "degraded" ? "" : startupFeedback || (latestStatus?.processing ? "Preparing profiles and starting state…"
        : latestStatus?.canCreate && !latestStatus.canImport ? "To import, open a fresh chat before sending a message." : "");
    }
  }
  function clearSetupChoices() {
    if (!inlineSetup) return;
    if (typeof ctx.dom.uninject === "function") ctx.dom.uninject(inlineSetup.wrapper); else inlineSetup.wrapper.remove();
    inlineSetup = null;
  }
  function renderSetupChoices() {
    const status = latestStatus;
    if (!status?.setupTargetMessageId || status.snapshot || ["idle", "disabled", "specialized", "permissions"].includes(status.code)) { clearSetupChoices(); return; }
    if (inlineSetup?.messageId === status.setupTargetMessageId && inlineSetup.chatId === activeChatId) { renderSetupProgress(); updateButtons(); return; }
    clearSetupChoices();
    if (typeof ctx.dom.findMessageElement !== "function" || typeof ctx.dom.inject !== "function") return;
    const bubble = ctx.dom.findMessageElement(status.setupTargetMessageId);
    if (!bubble) return;
    const wrapper = ctx.dom.inject(bubble, '<div class="sce-inline-setup" role="group" aria-label="Story setup choices"></div>', "beforeend");
    const root = wrapper.querySelector(".sce-inline-setup"), actions = element("div", "sce-actions"), hint = element("div", "sce-hint");
    hint.setAttribute("aria-live", "polite"); root.append(actions, hint);
    const choice = (label, description, action, primary = false) => {
      const container = element("div", "sce-setup-choice"), help = element("div", "sce-hint", description);
      help.id = `sce-setup-help-${routeGeneration}-${actions.children.length}`;
      const control = button(container, label, action, primary); control.setAttribute("aria-describedby", help.id);
      container.append(help); actions.append(container); return control;
    };
    inlineSetup = { wrapper, messageId: status.setupTargetMessageId, chatId: activeChatId,
      import: choice("Import Saved Setup", "Load saved profiles and starting scene.", chooseImport, true),
      create: choice("Create From Character Card", "Build profiles and scene from this card.", createFromCard, true), sceneOptions: sceneOptions(), progress: setupProgressView(), feedback: hint };
    inlineSetup.create.parentElement.append(inlineSetup.sceneOptions.root);
    root.insertBefore(inlineSetup.progress.root, hint); renderSetupProgress();
    updateButtons();
  }
  function addSnapshotDelete(root, name, kind, entityId, revision) {
    const confirmation = element("div", "sce-delete-confirmation"), controls = element("div", "sce-actions");
    confirmation.hidden = true;
    const remove = button(root, "Delete", () => { remove.hidden = true; confirmation.hidden = false; cancel.focus(); });
    remove.classList.add("sce-snapshot-delete");
    remove.setAttribute("aria-label", `Delete ${name} from the latest snapshot`);
    remove.dataset.snapshotDelete = "";
    const message = kind === "characters" ? `Delete ${name} and their tracked relationships and objectives from the latest snapshot?`
      : `Delete ${name} from the latest snapshot?`;
    confirmation.append(element("div", "sce-hint", message), controls);
    const cancel = button(controls, "Cancel", () => { confirmation.hidden = true; remove.hidden = false; remove.focus(); });
    const confirm = actionButton("Confirm Delete", `Deleting ${name}…`, () => [{ type: "story_remove_snapshot_entity", kind, entityId, revision }],
      { chatScoped: true, root: controls, feedbackTarget: snapshotFeedback });
    confirm.classList.add("sce-snapshot-delete");
    confirm.dataset.snapshotDelete = "";
    root.append(confirmation);
  }
  function renderSnapshot(snapshot, removableEntities, revision) {
    const expanded = new Set([...snapshotContent.querySelectorAll("details[data-snapshot-entry][open]")].map(details => details.dataset.snapshotEntry));
    castVoices.clearProfiles();
    snapshotContent.replaceChildren();
    if (!snapshot) { snapshotContent.append(element("div", "sce-hint", "No tracked scene is available yet.")); return; }
    const labels = { age: "Age", gender: "Gender", date: "Date", time: "Time", weather: "Weather", location: "Location", immediateContext: "Context", proximityAndContact: "Proximity / contact", sceneStatus: "Scene",
      face: "Face", eyes: "Eyes", skin: "Skin", body: "Body", distinguishingFeatures: "Features", hairAndGrooming: "Hair / grooming", dressAndLayers: "Clothing / layers", physicalState: "Condition", position: "Position", activity: "Activity", items: "Items", description: "Description", currentState: "Current state", connections: "Connections" };
    const record = (title, data, entryKey, removable) => {
      const root = element("div", "sce-record");
      let fields = root;
      if (entryKey) {
        const details = element("details", "sce-record-details");
        details.dataset.snapshotEntry = entryKey;
        details.open = expanded.has(entryKey);
        fields = element("div", "sce-record-fields");
        details.append(element("summary", "", title), fields);
        root.append(details);
      } else root.append(element("h4", "", title));
      for (const [key, value] of Object.entries(data)) if (value && value !== "Unknown") {
        const row = element("dl", "sce-row"); row.style.margin = "0"; row.append(element("dt", "", labels[key] ?? key), element("dd", "", String(value))); fields.append(row);
      }
      if (removable && removableEntities?.[removable.kind]?.includes(removable.id)) {
        addSnapshotDelete(fields, removable.name, removable.kind, removable.id, revision);
      }
      snapshotContent.append(root);
      return root;
    };
    record("World and current scene", { ...snapshot.world, date: formatStoryClockValue("date", snapshot.world.date), time: formatStoryClockValue("time", snapshot.world.time) }, "world");
    for (const { name, dueAt, timing, remainingSeconds, remainingIsReading } of snapshot.deadlines ?? []) {
      const unresolved = !dueAt || dueAt === "Unknown";
      const [date, time] = unresolved ? [] : dueAt.split("T");
      const due = unresolved ? "Unresolved" : `${formatStoryClockValue("date", date)} at ${formatStoryClockValue("time", time)}`;
      const countdown = formatDeadlineRemaining(remainingSeconds);
      record(name, { "Due at": due,
        ...(unresolved ? { Timing: timing } : {}), Countdown: countdown && remainingIsReading ? `${countdown} (last reported)` : countdown });
    }
    for (const char of snapshot.characters ?? []) {
      const profile = record(`${char.name} · ${char.role === "npc" ? "NPC" : char.role === "user" ? "User character" : "Main character"}`,
        { age: char.age, gender: char.gender, ...char.appearance, ...char.visible }, `characters:${char.id}`,
        char.role === "npc" ? { ...char, kind: "characters" } : null);
      castVoices.addProfile(profile, char);
    }
    castVoices.renderProfiles();
    const names = new Map((snapshot.characters ?? []).map(char => [char.id, char.name]));
    for (const rel of snapshot.relationships ?? []) record(`${names.get(rel.fromId) ?? rel.fromId} → ${names.get(rel.toId) ?? rel.toId}`, { Relationship: rel.publicStatus });
    for (const place of snapshot.places ?? []) record(place.name, { description: place.description, currentState: place.currentState, connections: place.connections }, `places:${place.id}`, { ...place, kind: "places" });
  }
  function destroyWidget() { if (widget) { try { widget.destroy(); } catch { /* host teardown */ } } widget = widgetButton = null; }
  function updateWidget(status) {
    if (!status?.chatId || status.code === "specialized" || status.config.showStatusWidget === false) { destroyWidget(); return; }
    if (!widget && typeof ctx.ui.createFloatWidget === "function") {
      try {
        widget = ctx.ui.createFloatWidget({ width: 48, height: 48, initialPosition: { x: 12, y: Math.max(72, Math.round(window.innerHeight * .42)) }, snapToEdge: true, chromeless: true, persistGeometry: "story-continuity-status", tooltip: "Story Continuity" });
        widgetButton = element("button", "sce-widget"); widgetButton.type = "button"; widgetButton.innerHTML = STORY_WIDGET_ICON;
        let start = null, dragged = false;
        widgetButton.addEventListener("pointerdown", event => { start = { x: event.clientX, y: event.clientY }; dragged = false; });
        widgetButton.addEventListener("pointermove", event => { if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) dragged = true; });
        widgetButton.addEventListener("click", () => { if (!dragged) tab.activate(); start = null; });
        const stop = widget.onDragEnd?.(() => { dragged = true; }); if (stop) cleanups.push(stop);
        widget.root.append(widgetButton);
      } catch { destroyWidget(); connectionHint.textContent = "Floating widget unavailable; grant UI panels permission to use it."; }
    }
    if (widgetButton) { widgetButton.dataset.state = status.processing ? "processing" : status.level === "green" ? "active" : ["setup", "ready", "loading"].includes(status.code) ? "setup" : "attention"; widgetButton.title = status.text; widgetButton.setAttribute("aria-label", `Story Continuity: ${status.text}`); }
  }
  function renderStatus(status) {
    if (disposed || activeChatId !== undefined && status.chatId !== activeChatId) return;
    if (activeChatId === undefined) activeChatId = status.chatId;
    if (status.awaitingSetup && !latestStatus?.awaitingSetup && !pendingSetup) {
      startupFeedback = "";
      setupFeedback.textContent = "Import a saved starting state or create one from the character card.";
    }
    if (status.setupProgress?.status === "failed" && !pendingSetup
      && latestStatus?.setupProgress?.startedAt !== status.setupProgress.startedAt) {
      setupFeedback.textContent = "Expand error details, then select Retry Setup when ready.";
    }
    setupFeedback.hidden = status.setupProgress?.status === "running";
    latestStatus = status;
    castVoices.showStatus(status);
    progressReceivedAt = Date.now(); syncProgressTimer(); renderSetupProgress();
    if (!sceneChoiceDirty) fillMissingSceneDetails = status.fillMissingSceneDetails === true;
    renderTrackerSettings(status.config, status.configRevision);
    statusText.textContent = status.text;
    const info = status.trackerInfo;
    effectiveMode.textContent = info ? `Effective output: ${info.outputMode}${info.outputMode === "plain" ? " (prompt-only JSON; select a structured mode if supported)" : ""}${info.provider ? ` · ${info.provider}` : ""}${info.model ? ` · ${info.model}` : ""}` : "";
    trackingHint.textContent = status.partialUpdates?.length
      ? `Valid updates are saved. Fields needing attention: ${status.partialUpdates.slice(0, 8).map(update => update.components?.length
        ? update.components.map(component => `${component.label}: ${component.field}${component.reviewSource ? " (review card source)" : ""}${component.shortened ? ` (shortened${component.originalLength ? ` from ${component.originalLength} characters` : ""})` : ""}`).join(", ")
        : update.fields.join(", ")).join("; ")}. ${info?.retryPaused ? `A later failure at message ${info.pendingMessageId || "awaiting retry"} has paused tracking; use Reprocess Latest Turn to retry it.` : "Later turns can continue."} A later complete valid replacement clears its warning. Use Retry Incomplete Tracking to retry incomplete components; later turns may be replayed.`
      : info?.retryPaused ? `Showing the saved failure for message ${info.pendingMessageId || "awaiting retry"}. Automatic retries are paused; later turns remain pending. Last tracked: ${info.lastTrackedMessageId || "none"}.`
      : info?.pendingMessageId ? `Tracking is pending for message ${info.pendingMessageId}. Last tracked: ${info.lastTrackedMessageId || "none"}.`
      : info?.lastTrackedMessageId ? `Last tracked message: ${info.lastTrackedMessageId}.` : "";
    revisionText.textContent = `Revision ${status.revision}${status.lastRevisionAt ? ` · Last revised ${new Date(status.lastRevisionAt).toLocaleString()}` : ""}`;
    badge.update({ text: status.processing ? "Updating" : status.code === "partial" ? "Partial" : status.code === "active" ? "Ready" : status.code === "setup" ? "Choose setup" : status.code === "idle" ? "Idle" : "Attention", color: status.level === "green" ? "success" : "warning" });
    tab.setBadge(status.level === "green" || status.code === "idle" ? null : "!");
    const retrievalInfo = status.retrievalInfo;
    retrievalHint.textContent = status.config.retrievalMode === "jev"
      ? retrievalInfo?.available ? "Uses the selected Decision connection; failures fall back to local selection." : retrievalInfo?.reason || "Decision availability will be checked when context is needed."
      : "Local selection is active. Jev requires a Decision connection and the Decisions permission.";
    retrievalStatus.textContent = [["Chat", retrievalInfo?.roleplay], ["Tracking", retrievalInfo?.tracking]].filter(([, info]) => info).map(([label, info]) => {
      const extra = Object.values(info.added ?? {}).reduce((sum, value) => sum + value, 0);
      return `${label}: ${info.outcome}${info.model ? ` (${info.model})` : ""}${extra ? `, ${extra} additional saved records` : ""}. ${info.reason ?? ""}`;
    }).join(" ");
    cardNotice.hidden = !status.cardChanged;
    cardNotice.textContent = "The card changed. Use Refresh Card Profiles to rebuild continuity from the edited card and selected history.";
    previewNotice.hidden = Boolean(status.snapshot || !status.setupPreview);
    previewNotice.textContent = previewNotice.hidden ? "" : `Setup incomplete — showing validated profiles and available scene details. ${status.setupPreview.unavailableFields?.length ? `Needs repair: ${status.setupPreview.unavailableFields.join(", ")}. ` : ""}These results are a preview until setup completes.`;
    renderSnapshot(status.snapshot ?? status.setupPreview?.snapshot, status.snapshot ? status.removableEntities : null, status.revision);
    renderSetupChoices(); updateButtons();
    const diagnosticKey = `${info?.lastAttemptAt ?? 0}:${info?.outcome ?? ""}`;
    if (!showPrivate) { privateText.textContent = "Private state is hidden."; diagnosticText.textContent = ""; diagnosticDetails.hidden = true; }
    else if (status.privateStateIncluded) {
      privateText.textContent = status.privateState ? JSON.stringify(status.privateState, null, 2)
        : status.setupPreviewState ? JSON.stringify({ status: "Incomplete setup preview", unavailableFields: status.setupPreview?.unavailableFields ?? [], state: status.setupPreviewState }, null, 2) : "No private state available."; lastPrivateRevision = status.revision;
      diagnosticDetails.hidden = false; diagnosticText.textContent = JSON.stringify({ lastAttempt: status.trackerDiagnostics ?? null, countdowns: status.countdownDiagnostics ?? [], totals: status.trackerMetrics ?? null }, null, 2); privateDiagnosticKey = diagnosticKey;
    } else if ((lastPrivateRevision !== status.revision || privateDiagnosticKey !== diagnosticKey) && !status.processing) { privateText.textContent = "Loading current private state…"; requestStatus(); }
  }
  async function handleSetupResult(payload) {
    const pending = pendingSetup;
    if (!pending || payload.requestId !== pending.id || payload.chatId !== activeChatId || pending.route !== routeGeneration) return;
    pendingSetup = null;
    setupFeedback.textContent = !payload.ok && pending.kind === "create" && latestStatus?.setupProgress?.status === "failed"
      ? "Setup stopped. Expand error details, then select Retry Setup when ready." : payload.message;
    updateButtons();
    startupFeedback = payload.ok ? "" : "Open Story Continuity to continue setup."; updateButtons();
    if (!payload.ok || !payload.fileText) { requestStatus(); return; }
    if (pending.picker) {
      try {
        const handle = await pending.picker;
        if (pending.route !== routeGeneration || disposed) return;
        const writable = await handle.createWritable();
        if (pending.route !== routeGeneration || disposed) { await writable.abort(); return; }
        await writable.write(payload.fileText); await writable.close();
        if (pending.route === routeGeneration) setupFeedback.textContent = "Initial setup saved.";
        return;
      } catch (error) { if (pending.route !== routeGeneration || disposed) return; if (error.name === "AbortError") { setupFeedback.textContent = "Save canceled."; return; } setupFeedback.textContent = `Save failed: ${error.message}. Use Download JSON File.`; }
    }
    if (pending.route === routeGeneration) { downloadText = payload.fileText; download.hidden = false; setupFeedback.textContent = "Setup ready. Select Download JSON File to save it."; }
  }
  const scenes = sceneActions(ctx, () => activeChatId);
  cleanups.push(() => scenes.destroy());
  function changeChat(chatId, refreshStatus = true) {
    if (disposed || chatId === activeChatId) return;
    flushTrackerSettings();
    clearSetupChoices();
    stopProgressTimer(); drawerProgress.root.hidden = true; drawerProgress.details.open = false; drawerProgress.error.textContent = "";
    scenes.close();
    activeChatId = chatId; castVoices.setChat(chatId); routeGeneration++; latestStatus = null; pendingSetup = null; downloadText = null; download.hidden = true; startupFeedback = "";
    generationBusy = false; lastPrivateRevision = -1; cleanupToken = null; fillMissingSceneDetails = false; sceneChoiceDirty = false;
    cleanupButton.textContent = cleanupLabel; feedback.textContent = snapshotFeedback.textContent = "";
    privateText.textContent = showPrivate ? "Loading private state…" : "Private state is hidden.";
    diagnosticText.textContent = ""; diagnosticDetails.hidden = true; diagnosticDetails.open = false; privateDiagnosticKey = ""; effectiveMode.textContent = trackingHint.textContent = "";
    statusText.textContent = chatId ? "Loading chat continuity…" : "Open a character chat to begin.";
    setupFeedback.textContent = "Save the original starting state and private profiles as a reusable JSON file.";
    setupFeedback.hidden = false;
    previewNotice.hidden = true; previewNotice.textContent = ""; renderSnapshot(null); destroyWidget();
    if (chatId && widgetConfig) updateWidget({ chatId, config: widgetConfig, code: "loading", text: "Loading chat continuity…" });
    updateButtons();
    if (refreshStatus) requestStatus();
  }
  cleanups.push(ctx.onBackendMessage(payload => {
    if (payload?.type?.startsWith("story_cast_voice")) { castVoices.receive(payload); return; }
    if ((payload?.type === "story_config_saved" || payload?.type === "story_action_result" && payload.ok === false) && finishTrackerSave(payload)) return;
    const pending = pendingActions.get(payload?.requestId);
    const actionFailed = payload?.type === "story_action_result" && payload.ok === false;
    const actionReplyReceived = pending && (!payload.chatId || pending.chatId === undefined || payload.chatId === pending.chatId)
      && (pending.replies.delete(payload.type) || actionFailed);
    const showActionReply = !payload?.requestId || actionReplyReceived && (pending.chatId === undefined || pending.chatId === activeChatId);
    if (actionReplyReceived && (!pending.replies.size || actionFailed)) {
      pendingActions.delete(payload.requestId); updateButtons();
      if (showActionReply) pending.feedbackTarget.textContent = payload.message ?? "Connections refreshed.";
    }
    if (payload?.type === "story_chat_deleted" && payload.chatId === activeChatId) changeChat(null);
    if (payload?.type === "story_status") renderStatus(payload);
    if (payload?.type === "story_connections") {
      connectionOptions = [{ value: "", label: "Active default connection" }, ...(payload.connections ?? []).map(entry => ({ value: entry.id, label: entry.name ?? entry.id }))];
      const current = connection.get(); connection.options(connectionOptions); connection.set(current); connectionHint.textContent = payload.error ?? "";
    }
    if (payload?.type === "story_retrieval_connections") {
      castVoices.setDecisionConnections(payload);
      retrievalConnectionOptions = [{ value: "", label: "Default Decision connection" }, ...(payload.connections ?? []).map(entry => ({ value: entry.id, label: entry.name ?? entry.id }))];
      const current = retrievalConnection.get(); retrievalConnection.options(savedRetrievalOptions(current)); retrievalConnection.set(current);
      retrievalHint.textContent = payload.error || "Choose a Decision connection in Lumiverse, then enable Jev-assisted selection.";
    }
    if (payload?.type === "story_setup_result") handleSetupResult(payload);
    if (payload?.type === "story_cleanup_scan" && showActionReply) { feedback.textContent = payload.message; cleanupToken = payload.count ? payload.token : null; cleanupButton.textContent = cleanupToken ? `Delete ${payload.count} Unused Files` : cleanupLabel; }
    if (payload?.type === "story_action_result" && showActionReply && (!payload.chatId || payload.chatId === activeChatId)) {
      if (!pending) feedback.textContent = payload.message;
      requestStatus();
    }
  }));
  function requestMissingChatStatus() {
    if (!disposed && activeChatId && !latestStatus) requestStatus();
  }
  cleanups.push(ctx.events.on("CHAT_SWITCHED", payload => {
    const chatId = typeof payload?.chatId === "string" ? payload.chatId : null;
    if (!followsLocalChat) changeChat(chatId);
    else if (chatId === activeChatId) requestMissingChatStatus();
  }));
  cleanups.push(ctx.events.on("CHAT_DELETED", payload => { if ((payload?.id ?? payload?.chatId) === activeChatId) changeChat(null); }));
  for (const name of ["GENERATION_STARTED", "GENERATION_ENDED", "GENERATION_STOPPED"]) cleanups.push(ctx.events.on(name, payload => { if (payload?.chatId === activeChatId) { generationBusy = name === "GENERATION_STARTED"; updateButtons(); if (name === "GENERATION_ENDED") castVoices.autoPlay(payload); } }));
  for (const name of ["MESSAGE_SENT", "MESSAGE_EDITED", "MESSAGE_DELETED", "MESSAGE_SWIPED", "SWIPE_EDITED"]) cleanups.push(ctx.events.on(name, payload => { if (activeChatId && payload?.chatId === activeChatId) { if (name !== "MESSAGE_SENT") scenes.close(); castVoices.messageChanged(name, payload); requestStatus(); } }));
  for (const name of ["CHARACTER_MESSAGE_RENDERED", "USER_MESSAGE_RENDERED"]) cleanups.push(ctx.events.on(name, payload => { if (payload?.chatId === activeChatId && payload.messageId === latestStatus?.setupTargetMessageId) renderSetupChoices(); }));
  cleanups.push(tab.onActivate(() => { requestStatus(); castVoices.activate(); }));
  try {
    // Set the window's chat before ready() releases any queued backend status.
    if (typeof ctx.state?.get === "function" && typeof ctx.state.subscribe === "function") {
      const active = ctx.state.get("chat.active");
      cleanups.push(ctx.state.subscribe("chat.active", ({ chatId }) => changeChat(chatId ?? null, Boolean(chatId))));
      followsLocalChat = true;
      cleanups.push(ctx.events.on("CONNECTED", requestMissingChatStatus));
      changeChat(active?.chatId ?? null, false);
    } else if (typeof ctx.getActiveChat === "function") changeChat(ctx.getActiveChat()?.chatId ?? null, false);
  } catch { /* Hosts without local chat state can report it through events and status. */ }
  ctx.ready();
  if (!latestStatus) requestStatus();
  send({ type: "story_get_connections" });
  send({ type: "story_get_retrieval_connections" });
  return () => { flushTrackerSettings(); disposed = true; routeGeneration++; clearSetupChoices(); destroyWidget(); for (const handle of mounts.reverse()) { try { handle.destroy(); } catch { /* host teardown */ } } for (const cleanup of cleanups.reverse()) { try { cleanup(); } catch { /* host teardown */ } } ctx.dom.cleanup(); };
}
