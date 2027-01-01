/** 研学标书样式：自包含冰蓝 token，全部作用域在 .bid-shell / .bid-* 下，不改宿主样式。 */
export const BID_CSS = String.raw`
/* harness 研学外壳没有全局旧 token：在标书根节点自包含定义，全部选择器限定 .bid-*，不外泄。 */
.bid-shell {
  --bg: #F2F3F6; --panel: #FFFFFF; --text: #1D1D1F; --sub: #6E6E73; --line: #E3E6EC;
  --r-card: 16px; --sh-soft: 0 1px 2px rgba(56, 84, 130, .08), 0 8px 20px -14px rgba(70, 110, 170, .28);
  --ease: cubic-bezier(.2, .7, .2, 1); --font: "PingFang SC", "SF Pro SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  --orange: #4A6FA5; --red: #D64545; --focus: 0 0 0 3px rgba(143, 180, 232, .35);
  --bid-blue: #A8C5EE; --bid-blue-hover: #8FB4E8; --bid-blue-deep: #6A9BE0;
  box-sizing: border-box; color: var(--text); font-family: var(--font); font-size: 14px; line-height: 1.5;
  background: radial-gradient(1200px 380px at 70% -120px, rgba(168,197,238,.35), transparent 70%), var(--bg);
}
.bid-shell * { box-sizing: border-box; }
/* 研学标书（#/bid）专用样式：复用 tokens.css 变量，不修改既有页面样式。 */

.bid-shell { height: 100%; overflow-y: auto; scrollbar-width: none; padding: 4px 4px 40px; }
.bid-shell::-webkit-scrollbar { display: none; }
.bid-page { max-width: 1080px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; color: var(--text); font-family: var(--font); }
.bid-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.bid-h1 { margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -.2px; }
.bid-sub { margin: 6px 0 0; font-size: 13px; color: var(--sub); }
.bid-back { display: inline-block; margin-bottom: 8px; font-size: 12px; color: var(--sub); text-decoration: none; }
.bid-back:hover { color: var(--orange); }

.bid-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--r-card); box-shadow: var(--sh-soft); padding: 18px 20px; display: flex; flex-direction: column; gap: 12px; }
.bid-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.bid-card-title { font-size: 15px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
.bid-count { font-size: 12px; font-weight: 600; color: var(--sub); background: var(--bg); border-radius: 999px; padding: 1px 8px; }

.bid-row { display: flex; align-items: center; gap: 10px; }
.bid-row-wrap { flex-wrap: wrap; }
.bid-grow { flex: 1 1 200px; min-width: 160px; }
.bid-muted { font-size: 12px; color: var(--sub); }
.bid-small { font-size: 11px; }
.bid-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--sub); word-break: break-all; }

.bid-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--sub); }
.bid-field-inline { flex-direction: row; align-items: center; gap: 8px; }
.bid-input { height: 38px; padding: 0 12px; border: 1px solid var(--line); border-radius: 10px; background: #fff; font-size: 14px; color: var(--text); font-family: inherit; outline: none; transition: box-shadow .16s var(--ease), border-color .16s var(--ease); }
.bid-input:focus { border-color: var(--orange); box-shadow: var(--focus); }
.bid-select { min-width: 128px; padding-right: 8px; }
.bid-textarea { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; font-size: 13px; line-height: 1.6; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text); resize: vertical; outline: none; }
.bid-textarea:focus { border-color: var(--orange); box-shadow: var(--focus); }
.bid-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--sub); cursor: pointer; }

.bid-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--line); background: #fff; color: var(--text); font-size: 13px; font-weight: 600; font-family: inherit; cursor: pointer; text-decoration: none; white-space: nowrap; transition: border-color .16s var(--ease), box-shadow .16s var(--ease), opacity .16s var(--ease); }
.bid-btn:hover:not(:disabled):not(.is-disabled) { border-color: #D6D6E0; box-shadow: 0 2px 8px rgba(24, 24, 40, .06); }
.bid-btn:focus-visible { outline: none; box-shadow: var(--focus); }
.bid-btn:disabled, .bid-btn.is-disabled { opacity: .48; cursor: not-allowed; pointer-events: none; }
.bid-btn-primary { background: var(--bid-blue); border-color: var(--bid-blue); color: #1D1D1F; }
.bid-btn-primary:hover:not(:disabled):not(.is-disabled) { border-color: var(--bid-blue-hover); box-shadow: 0 4px 12px rgba(106, 155, 224, .26); }
.bid-btn-danger { color: var(--red); border-color: #F6D5D3; }
.bid-btn-danger:hover:not(:disabled) { border-color: var(--red); }
.bid-btn-ghost { background: transparent; border-color: transparent; color: var(--sub); }
.bid-btn-ghost:hover:not(:disabled) { color: var(--text); box-shadow: none; }
.bid-btn-sm { height: 30px; padding: 0 10px; font-size: 12px; border-radius: 8px; }

.bid-banner { border-radius: 10px; padding: 10px 14px; font-size: 13px; line-height: 1.6; border: 1px solid transparent; display: flex; flex-direction: column; gap: 4px; }
.bid-banner-ok { background: #E8F6EE; color: #1E7A46; border-color: #C9EAD6; }
.bid-banner-info { background: #EEF3FF; color: #2D4FA8; border-color: #D6E1FB; }
.bid-banner-warn { background: #FFF5E5; color: #9A5B00; border-color: #FBE0B4; }
.bid-banner-error { background: #FDECEB; color: #A8241C; border-color: #F7C9C5; }
.bid-banner a { color: inherit; font-weight: 700; text-decoration: underline; }

.bid-tag { display: inline-flex; align-items: center; font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 6px; background: var(--bg); color: var(--sub); border: 1px solid var(--line); }
.bid-tag-protect { background: #FFF1E4; color: #B3600A; border-color: #FBD9B4; }
.bid-badge { display: inline-flex; align-items: center; font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: #F0F0F4; color: #6E6E78; }
.bid-status-success, .bid-task-succeeded, .bid-stage-parsed { background: #E3F5EA; color: #1E7A46; }
.bid-status-edited { background: #E9F0FF; color: #2D4FA8; }
.bid-status-error, .bid-task-failed, .bid-task-submission_unknown { background: #FBE4E4; color: #B33535; }
.bid-status-stale, .bid-task-cancelled { background: #FFF1E4; color: #B3600A; }
.bid-status-missing { background: #F0F0F4; color: #7A7A85; }
.bid-task-running, .bid-task-submitting, .bid-task-prepared, .bid-task-pending { background: #FFF1E4; color: #C4620F; }
.bid-stage-created { background: #F0F0F4; color: #6E6E78; }
.bid-stage-analyzed { background: #E3F5EA; color: #1E7A46; }
.bid-badge.bid-status-parsing { background: #FFF1E4; color: #C4620F; }
.bid-badge.bid-status-pending { background: #F0F0F4; color: #6E6E78; }
.bid-badge.bid-status-ready { background: #E3F5EA; color: #1E7A46; }
.bid-badge.bid-status-needs_ocr { background: #FFF1E4; color: #B3600A; }
.bid-badge.bid-status-failed { background: #FBE4E4; color: #B33535; }

.bid-empty { padding: 26px 8px; text-align: center; color: var(--sub); font-size: 13px; }
.bid-empty a, .bid-item a { color: var(--orange); }

/* 项目列表 */
.bid-proj-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.bid-proj-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: #fff; transition: border-color .16s var(--ease), box-shadow .16s var(--ease); }
.bid-proj-row:hover { border-color: #D6D6E0; box-shadow: 0 2px 10px rgba(24, 24, 40, .05); }
.bid-proj-row.is-archived { background: #FAFAFC; }
.bid-proj-row.is-archived .bid-proj-name { color: var(--sub); }
.bid-proj-main { flex: 1; min-width: 0; text-decoration: none; color: inherit; display: flex; flex-direction: column; gap: 6px; }
.bid-proj-name { font-size: 15px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
.bid-proj-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--sub); }
.bid-proj-actions { display: flex; gap: 8px; flex-shrink: 0; }

/* 步骤条 */
.bid-steps { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 14px; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; }
.bid-step { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 8px; font-size: 13px; color: var(--sub); text-decoration: none; }
.bid-step.is-active { background: #FFF1E4; color: #C4620F; font-weight: 700; }
.bid-step.is-disabled { opacity: .6; cursor: default; }
.bid-step-no { width: 18px; height: 18px; border-radius: 50%; background: #ECECF2; color: #6E6E78; font-size: 11px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
.bid-step.is-active .bid-step-no { background: var(--orange); color: #fff; }
.bid-step-sep { color: #C4C4CE; font-size: 12px; }

/* 上传 */
.bid-drop { position: relative; border: 1.5px dashed #D4D4DE; border-radius: 12px; padding: 28px 18px; text-align: center; background: #FAFAFC; cursor: pointer; transition: border-color .16s var(--ease), background .16s var(--ease); }
.bid-drop:hover, .bid-drop.is-over { border-color: var(--orange); background: #FFF8F1; }
.bid-drop:focus-visible { outline: none; box-shadow: var(--focus); }
.bid-file-input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.bid-drop-main { font-size: 14px; font-weight: 600; color: var(--text); }
.bid-drop-hint { margin-top: 6px; font-size: 12px; color: var(--sub); }
.bid-upload-bar { justify-content: space-between; align-items: flex-end; }

.bid-file-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.bid-file-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; }
.bid-file-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.bid-file-name { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; font-weight: 600; }
.bid-filename { word-break: break-all; }
.bid-file-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--sub); }
.bid-file-error { font-size: 12px; color: #B33535; }
.bid-file-actions { display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }

.bid-progress { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--sub); }
.bid-progress-track { flex: 1 1 160px; height: 6px; border-radius: 999px; background: #ECECF2; overflow: hidden; }
.bid-progress-fill { height: 100%; border-radius: 999px; background: var(--orange); transition: width .3s var(--ease); }
.bid-logs { max-height: 180px; overflow-y: auto; background: #FAFAFC; border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.bid-log-empty { color: var(--muted); }
.bid-log-line { display: flex; gap: 8px; color: #4A4A55; line-height: 1.5; }
.bid-log-at { color: var(--muted); flex-shrink: 0; font-variant-numeric: tabular-nums; }

.bid-preview-meta { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--sub); }
.bid-warn-text { color: #9A5B00; }
.bid-md-preview { margin: 0; max-height: 460px; overflow: auto; background: #FAFAFC; border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; font-size: 12.5px; line-height: 1.65; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #2A2A32; }

/* 解析确认 */
.bid-file-tab { display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--line); background: #fff; font-size: 13px; font-weight: 600; color: var(--text); cursor: pointer; font-family: inherit; }
.bid-file-tab.is-active { border-color: var(--orange); background: #FFF8F1; color: #C4620F; }
.bid-file-tab:disabled { opacity: .45; cursor: not-allowed; }
.bid-analysis-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.bid-stats { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.bid-stat { display: inline-flex; align-items: center; font-size: 12px; font-weight: 600; padding: 3px 10px; border-radius: 999px; }

.bid-items { display: flex; flex-direction: column; gap: 10px; }
.bid-item { background: var(--panel); border: 1px solid var(--line); border-left: 3px solid var(--line); border-radius: var(--r-card); box-shadow: var(--sh-soft); padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.bid-item-success { border-left-color: #3E9A6C; }
.bid-item-edited { border-left-color: #3D6BD6; }
.bid-item-error { border-left-color: var(--red); }
.bid-item-stale { border-left-color: var(--orange); }
.bid-item-missing { border-left-color: #C4C4CE; background: #FCFCFD; }
.bid-item-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.bid-item-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.bid-item-no { font-size: 12px; font-weight: 700; color: var(--muted); font-variant-numeric: tabular-nums; }
.bid-item-label { font-size: 15px; font-weight: 700; }
.bid-item-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.bid-item-summary { font-size: 13px; line-height: 1.6; color: #4A4A55; word-break: break-word; }
.bid-item-error { font-size: 12.5px; color: #B33535; line-height: 1.5; word-break: break-word; }
.bid-item-detail { display: flex; flex-direction: column; gap: 10px; border-top: 1px dashed var(--line); padding-top: 10px; }
.bid-detail-title { font-size: 12px; font-weight: 700; color: var(--sub); margin-bottom: 4px; }
.bid-json { margin: 0; max-height: 280px; overflow: auto; background: #FAFAFC; border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; font-size: 12px; line-height: 1.6; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-word; color: #2A2A32; }
.bid-json-text { font-family: var(--font); font-size: 13px; }
.bid-detail-meta { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--sub); }
.bid-editor { display: flex; flex-direction: column; gap: 8px; border-top: 1px dashed var(--line); padding-top: 10px; }
.bid-editor-tip { font-size: 12px; color: var(--sub); line-height: 1.6; }

/* 方案生成 */
.bid-draft-meta { display: flex; align-items: center; gap: 8px 16px; flex-wrap: wrap; font-size: 12px; color: var(--sub); }
.bid-draft-meta strong { color: var(--text); }
.bid-draft-warnings { display: flex; flex-direction: column; gap: 8px; }
.bid-draft-section { background: var(--panel); border: 1px solid var(--line); border-radius: var(--r-card); box-shadow: var(--sh-soft); padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; }
.bid-draft-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap; }
.bid-draft-section-title { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 700; }
.bid-draft-sources { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.bid-draft-pre { margin: 0; max-height: 420px; overflow: auto; background: #FAFAFC; border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; font-size: 13px; line-height: 1.7; font-family: var(--font); white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; tab-size: 2; color: #2A2A32; }

/* 登录门 */
.bid-login-wrap { min-height: 480px; display: flex; align-items: center; justify-content: center; padding: 24px; font-family: var(--font); }
.bid-login-card { width: 100%; max-width: 380px; background: var(--panel); border: 1px solid var(--line); border-radius: 18px; box-shadow: var(--sh-soft); padding: 26px 24px; display: flex; flex-direction: column; gap: 14px; }
.bid-login-title { font-size: 18px; font-weight: 700; color: var(--text); text-align: center; }
.bid-devcode { font-size: 13px; color: #C4620F; background: #FFF5E5; border: 1px dashed #F5C98E; border-radius: 10px; padding: 8px 12px; text-align: center; }
.bid-login-note { margin: 0; font-size: 12px; color: var(--muted); text-align: center; line-height: 1.6; }
.bid-login-card .bid-btn-primary { height: 40px; font-size: 14px; }
.bid-login-card .bid-field .bid-row .bid-input { flex: 1; min-width: 0; }
`;
