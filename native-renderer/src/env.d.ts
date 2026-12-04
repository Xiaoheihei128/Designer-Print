/**
 * report-designer 源码里的 Vite 资源导入（`?inline` / `?raw`）在 tsc 下没有类型。
 * 这些模块在 SSR 打包时由 Vite 处理，这里只补声明让类型检查不被无关错误淹没。
 */
declare module '*?inline' {
  const src: string
  export default src
}

declare module '*?raw' {
  const src: string
  export default src
}

declare module '*.css' {}
