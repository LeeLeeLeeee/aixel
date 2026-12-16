export function redactError(raw: string): string {
  return raw
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\b(?:Bearer|Basic)\s+[\w.+/=-]+/gi, '***')
    .replace(/(["'](?:set-cookie|cookie)["'][ \t]*:[ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')/gi,
      (_match, header: string) => header + (_match[header.length] === '"' ? '"***"' : "'***'"))
    .replace(/(\b(?:set-cookie|cookie)[ \t]*:[ \t]*)[^\r\n]*/gi, '$1***')
    .replace(/((?:(?:[\w.-]*[_-])?(?:api[-_ ]?key|token|password|secret|session[-_]?id)(?:[_-][\w.-]+)?|[\w.-]*token|authorization|비밀번호|인증[ _-]?키)["']?[ \t]*[:=][ \t]*|cookie["']?[ \t]*=[ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;}]+)/giu, '$1***')
    .replace(/(--(?:api[-_]?key|[\w.-]*token|password|secret|session[-_]?id)\s+)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '$1***')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '***')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1***@')
    .replace(/\b(?:sk-(?:ant-)?[\w-]{12,}|gh[pousr]_[a-zA-Z0-9]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, '***')
    .slice(0, 2400)
}

export function errorRaw(raw: string): string {
  return raw.replace(
    /"(?:(?:file:\/\/|~?\/|[A-Za-z]:[\\/]|\\\\)[^"\r\n]+)"|'(?:(?:file:\/\/|~?\/|[A-Za-z]:[\\/]|\\\\)[^'\r\n]+)'|`+(?:file:\/\/|~?\/|[A-Za-z]:[\\/]|\\\\)[^`\r\n]+`+|(^|[ \t=(\[,:])(?:file:\/\/|~?\/|[A-Za-z]:[\\/]|\\\\)[^\r\n"'`<>|,;\])]*[^\s"'`<>|,;\])]/gm,
    (_match, prefix?: string) => `${prefix ?? ''}[경로 가림]`
  )
}
