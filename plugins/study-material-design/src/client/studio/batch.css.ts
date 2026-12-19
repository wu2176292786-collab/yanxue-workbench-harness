export const BATCH_CSS = `
.yx-b-pick,.yx-b-bar,.yx-b-row,.yx-b-actions,.yx-b-hero,.yx-b-dialog header{display:flex;align-items:center;gap:8px}
.yx-b-pick{gap:0}
.yx-b-pick .yx-ms-item{flex:1;min-width:0;padding-left:5px;min-height:32px}
.yx-b-pick .yx-ms-item:first-child{padding-left:31px}
.yx-b-check{flex:none;display:grid;place-items:center;width:26px;align-self:stretch;cursor:pointer}
.yx-b-check input{appearance:auto;cursor:pointer;width:15px;height:15px;margin:0;accent-color:#456de0}
.yx-b-check input:disabled{cursor:default;opacity:.45}
.yx-b-bar{flex:none;gap:4px;border-top:1px solid var(--ig-line,#e1e7f1);padding-top:8px}
.yx-b-bar .yx-b-primary{flex:1}
.yx-b-dialog{margin:auto;width:min(624px,94vw);max-width:none;max-height:90dvh;border:0;border-radius:18px;padding:0;box-shadow:0 22px 76px #13294e4a;color:#20324d;background:#fff;font:13px/1.5 system-ui,"PingFang SC",sans-serif;overflow:hidden}
.yx-b-dialog[open]{display:flex;flex-direction:column}
.yx-b-dialog::backdrop{background:rgb(16 32 65 / 38%)}
.yx-b-dialog *{box-sizing:border-box}
.yx-b-dialog button{font:inherit;cursor:pointer;border:0;background:none;color:inherit}
.yx-b-dialog :disabled,.yx-b-bar button:disabled{cursor:default}
.yx-b-dialog button:focus-visible,.yx-b-dialog :is(input,select,textarea):focus{outline:2px solid #729bff;outline-offset:1px}
.yx-b-dialog header,.yx-b-dialog footer{flex:none;padding:18px 22px;justify-content:space-between}
.yx-b-dialog h2{margin:0;font-size:19px;font-weight:650;display:flex;align-items:center;gap:10px}
.yx-b-dialog small{background:#edf3ff;color:#375ea8;padding:2px 7px;border-radius:6px;font-size:12px;font-weight:500}
.yx-b-dialog p,.yx-b-meta,.yx-b-caption{display:block;color:#5e6e84;font-size:12px;margin:3px 0 0;overflow-wrap:anywhere}
.yx-b-hero{margin:0 22px 12px;padding:10px;background:#f1f5fc;border-radius:10px;gap:12px}
.yx-b-hero img{width:72px;height:50px;object-fit:contain;background:#fff;border-radius:6px}
.yx-b-list{min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 22px 16px;display:block}
.yx-b-list article{border:1px solid #dae1eb;border-radius:12px;margin:0 0 9px;padding:0 12px;background:white}
.yx-b-list article.is-open{border-color:#8facf1}
.yx-b-row>button:first-child{display:flex;align-items:center;gap:11px;flex:1;min-width:0;text-align:left;padding:12px 0}
.yx-b-row>button:first-child span:nth-child(2){flex:1;min-width:0}
.yx-b-row strong{font-size:14px;margin-right:4px}
.yx-b-caption{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yx-b-row>button[aria-expanded=true] svg{transform:rotate(180deg)}
.yx-b-index{font-size:12px;font-weight:600;color:#4265ad;background:#edf3ff;width:25px;height:25px;display:grid;place-items:center;border-radius:50%}
.yx-b-dialog .yx-b-save{color:#315fc6;display:flex;align-items:center;gap:4px}
.yx-b-inputs{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px 12px;padding:0 0 12px}
.yx-b-inputs.is-size{grid-template-columns:repeat(3,minmax(0,1fr))}
.yx-b-inputs label{min-width:0;display:flex;flex-direction:column;gap:4px;color:#526279;font-size:12px}
.yx-b-inputs :is(input,select,textarea){min-width:0;background:#fff;color:#1f2b3c;width:100%;font-family:inherit;font-size:13px;border:1px solid #cbd6e3;border-radius:7px;padding:6px 8px;min-height:34px}
.yx-b-dialog .yx-b-warning{display:block;color:#a14416;font-size:12px}
.yx-b-dialog footer{border-top:1px solid #e1e6ef;padding-top:12px}
.yx-b-dialog footer p{margin:0 0 10px}
.yx-b-actions{justify-content:space-between;flex-wrap:wrap}
.yx-b-dialog .yx-b-primary,.yx-b-bar .yx-b-primary{display:flex;align-items:center;justify-content:center;gap:6px;color:#fff;border:0;font-size:13px;font-weight:600;background:linear-gradient(105deg,#396bd2,#6353d7);border-radius:9px;cursor:pointer;min-height:36px;padding:8px 12px}
.yx-b-dialog .yx-b-primary:disabled,.yx-b-bar .yx-b-primary:disabled{opacity:.48;cursor:default}
.yx-accept .yx-accept-file{display:block;color:#315fc6;overflow-wrap:anywhere;margin-bottom:12px}
.yx-accept .yx-accept-file img{display:block;width:100%;height:min(34dvh,280px);object-fit:contain;border-radius:10px;background:#f1f5fc;margin-bottom:7px}
.yx-accept .yx-b-list p{font-size:13px;margin:6px 0}
.yx-accept .yx-accept-risk{display:flex;align-items:center;gap:9px;padding:12px;margin:12px 0 0;color:#743411;background:#fff4e8;border-radius:9px;cursor:pointer}
.yx-accept .yx-accept-risk input{width:16px;height:16px;flex:none;appearance:auto;accent-color:#375ea8}
.yx-b-dialog.yx-print{width:min(910px,95vw)}
.yx-print-options,.yx-print-card>div,.yx-print-check{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.yx-print-options{margin:12px 0}
.yx-print a,.yx-print-upload,.yx-accept a{color:#315fc6;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.yx-print-upload{position:relative;border-radius:7px;padding:7px 10px;background:#edf3ff;text-decoration:none}
.yx-print-upload:focus-within{outline:2px solid #729bff}
.yx-print-upload input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.yx-print-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(235px,100%),1fr));gap:12px;margin-top:14px}
.yx-print-card{padding:12px;border:1px solid #dbe3ee;border-radius:12px}
.yx-print-card[data-active=true]{border-color:#3865c9;box-shadow:inset 0 0 0 1px #3865c9;background:#f5f9ff}
.yx-print-card>button{width:100%;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:0;gap:10px}
.yx-print-card>button span{color:#325ec3;font-size:12px}
.yx-print-card img{width:100%;height:clamp(115px,26vh,270px);object-fit:contain;border-radius:6px;background:#eff2f6}
.yx-print-card>div{margin-top:8px;font-size:12px}
.yx-print-check input{appearance:auto;accent-color:#315fc6;width:16px;height:16px;margin:0}
@media(max-width:520px){
  .yx-b-dialog header,.yx-b-dialog footer,.yx-b-list{padding-left:12px;padding-right:12px}
  .yx-b-hero{margin-inline:12px}
  .yx-b-inputs:not(.is-size){grid-template-columns:minmax(0,1fr)}
  .yx-b-actions{gap:4px}
  .yx-b-dialog .yx-b-primary{font-size:12px;padding-inline:8px}
}
`
