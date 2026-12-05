/**
 * 用户层（profile cordis.patch.yml）的提取与重写。
 *
 * 背景：dsh 把用户在界面里的设置写进 profile 自己的 cordis.patch.yml，而容器
 * 每次启动都会用镜像内容重建这个目录。为保留用户选择，入口脚本曾把「上一次
 * 启动时整个文件」原样接回新 profile 后面。但那个文件本身就是「镜像默认 + 上次
 * 追加」，于是每重启一次就整份复制一次；镜像里的默认值后来改了（例如抓取从
 * http 直连改走内网代理），旧副本仍排在最后、按「后者覆盖」的规则把新默认
 * 压了回去，实例就这样静默退回了直连。
 *
 * 现在用显式标记区分两层：
 *   - 标记之前：镜像提供的默认配置；
 *   - 标记之后：真正的用户层。
 * 每次启动只保留标记之后的部分，并在写回时重新打标记。没有标记的历史文件
 * 按下面三种情况判断，无法确认归属的一律丢弃（保留一份备份），绝不把旧的
 * 镜像副本当成用户选择复活。
 */

/** 追加在镜像默认配置之后、用户层之前的标记行。 */
export const USER_LAYER_MARKER
  = '# >>> yx-user-layer: 容器重启保留；此标记之后的条目覆盖镜像默认值 >>>'

/** 镜像 profile 模板的固定首行注释，用来识别「整份旧文件被追加」的历史损坏。 */
export const PROFILE_TEMPLATE_HEADER
  = '# Your patch layer for this dsh profile, applied after every bundle layer:'

/** @typedef {{ userLayer: string, reason: 'empty' | 'marker' | 'base-prefix' | 'legacy-duplicated' | 'legacy-unknown' }} ExtractedUserLayer */

/**
 * 从上次保存的 profile patch 中提取真正的用户层。
 *
 * @param {string | undefined} saved 上次启动时保留下来的 cordis.patch.yml 全文。
 * @param {string | undefined} imageBase 当前镜像内的 cordis.patch.yml 全文。
 * @returns {ExtractedUserLayer} 用户层文本（已去首尾空白）与判定依据。
 */
export function extractUserLayer(saved, imageBase) {
  const text = saved ?? ''
  const trimmed = text.trim()
  if (trimmed === '') return { userLayer: '', reason: 'empty' }

  // 1) 有标记：只取最后一个标记之后的内容。用户层内部若碰巧出现同名字符串
  //    （正常配置不会），取最后一个也更接近 dsh 最近一次写入。
  const markerIndex = text.lastIndexOf(USER_LAYER_MARKER)
  if (markerIndex !== -1) {
    return { userLayer: text.slice(markerIndex + USER_LAYER_MARKER.length).trim(), reason: 'marker' }
  }

  // 2) 无标记但以当前镜像默认值开头：后面可能是旧版本入口脚本接上的用户层，
  //    也可能又是整份旧文件。含模板首行注释说明是整份复制，必须丢弃。
  const base = (imageBase ?? '').trimEnd()
  if (base !== '' && trimmed.startsWith(base)) {
    const remainder = trimmed.slice(base.length).trim()
    if (remainder === '') return { userLayer: '', reason: 'base-prefix' }
    if (remainder.includes(PROFILE_TEMPLATE_HEADER)) {
      return { userLayer: '', reason: 'legacy-duplicated' }
    }
    return { userLayer: remainder, reason: 'base-prefix' }
  }

  // 3) 其余情况（旧文件被原地改过、或只剩旧镜像副本）：无法确认哪些是用户选择，
  //    丢弃。用户最多少量界面偏好重置一次，换来的是不会再复活旧的网络配置。
  return { userLayer: '', reason: 'legacy-unknown' }
}

/**
 * 把镜像默认配置与用户层拼成一份新的 profile patch（最多一个标记）。
 *
 * @param {string} imageBase 当前镜像内的 cordis.patch.yml 全文。
 * @param {string} userLayer 已提取的用户层（可为空）。
 * @returns {string} 可写入 profile 的完整文本。
 */
export function composeProfilePatch(imageBase, userLayer) {
  const base = (imageBase ?? '').trimEnd()
  const user = (userLayer ?? '').trim()
  if (user === '') return `${base}\n`
  return `${base}\n\n${USER_LAYER_MARKER}\n${user}\n`
}
