// spike 桩：原仓库按 Project/WorkBuddy 收件箱定位文件；spike 直接指定工件路径
let target: { fullPath: string; fileName: string } | null = null;
export function __setTargetPptx(fullPath: string) {
  target = { fullPath, fileName: fullPath.split("/").pop() || fullPath };
}
export async function findTargetPptxFileForProject(): Promise<{ fullPath: string; fileName: string } | null> {
  return target;
}
