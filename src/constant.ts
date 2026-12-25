// Internal element data attributes
export const RB_APP_ID = 'data-rb-id'
export const RB_SCRIPT_ID = 'data-rb-script-id'
export const RB_DATA_FLAG = 'data-rb-flag'
export const CONTAINER_POSITION_DATA_FLAG = 'data-container-position-flag'
export const CONTAINER_OVERFLOW_DATA_FLAG = 'data-container-overflow-flag'
export const LOADING_DATA_FLAG = 'data-loading-flag'
export const RB_DATA_ATTACH_CSS_FLAG = 'data-rb-attach-css-flag'

// Runtime constants and default loading markup
export const RB_IFRAME_CLASS = 'rb_iframe'
export const RB_ALL_EVENT = '_rb_all_event'
export const RB_SHADE_STYLE = 'position: fixed; z-index: 2147483647; visibility: hidden; inset: 0px; backface-visibility: hidden;'
export const RB_LOADING_STYLE = 'position: absolute; width: 100%; height: 100%; display: flex; justify-content: center; align-items: center; z-index:1;'

export const RB_LOADING_SVG = `<svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
<rect x="1" y="4" width="6" height="14" opacity="1">
  <animate id="spinner_aqiq" begin="0;spinner_xVBj.end-0.25s" attributeName="y" dur="0.75s" values="1;5" fill="freeze"/>
  <animate begin="0;spinner_xVBj.end-0.25s" attributeName="height" dur="0.75s" values="22;14" fill="freeze"/>
  <animate begin="0;spinner_xVBj.end-0.25s" attributeName="opacity" dur="0.75s" values="1;.2" fill="freeze"/>
</rect>
<rect x="9" y="4" width="6" height="14" opacity=".4">
  <animate begin="spinner_aqiq.begin+0.15s" attributeName="y" dur="0.75s" values="1;5" fill="freeze"/>
  <animate begin="spinner_aqiq.begin+0.15s" attributeName="height" dur="0.75s" values="22;14" fill="freeze"/>
  <animate begin="spinner_aqiq.begin+0.15s" attributeName="opacity" dur="0.75s" values="1;.2" fill="freeze"/>
</rect>
<rect x="17" y="4" width="6" height="14" opacity=".3">
  <animate id="spinner_xVBj" begin="spinner_aqiq.begin+0.3s" attributeName="y" dur="0.75s" values="1;5" fill="freeze"/>
  <animate begin="spinner_aqiq.begin+0.3s" attributeName="height" dur="0.75s" values="22;14" fill="freeze"/>
  <animate begin="spinner_aqiq.begin+0.3s" attributeName="opacity" dur="0.75s" values="1;.2" fill="freeze"/>
</rect></svg>`

// Diagnostic tip messages
export const RB_TIPS_NO_URL = 'url参数为空'
export const RB_TIPS_RELOAD_DISABLED = '子应用调用`reload`无法生效'
export const RB_TIPS_NO_SUBJECT = '事件订阅数量为空'
export const RB_TIPS_NO_FETCH = 'window上不存在`fetch`属性，需要自行`polyfill`'
export const RB_TIPS_NOT_SUPPORTED = '当前浏览器不支持RB，子应用将采用iframe方式渲染'
export const RB_TIPS_SCRIPT_ERROR_REQUESTED = '脚本请求出现错误'
export const RB_TIPS_CSS_ERROR_REQUESTED = '样式请求出现错误'
export const RB_TIPS_HTML_ERROR_REQUESTED = 'html请求出现错误'
export const RB_TIPS_REPEAT_RENDER = '沙盒组件短时间重复渲染了两次，可能存在性能问题请检查代码'
export const RB_TIPS_NO_SCRIPT = '目标Script尚未准备好或已经被移除'
export const RB_TIPS_GET_ELEMENT_BY_ID = '不支持document.getElementById()传入特殊字符，请参考document.querySelector文档'
