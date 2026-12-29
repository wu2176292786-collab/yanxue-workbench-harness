// 固定来源。前两列为地区简称和文旅部全国文化信息联播栏目，后三列为地方教育、文旅部门和政府门户。
export const regions = [
  ["北京","bj","jw.beijing","whlyj.beijing","www.beijing"],
  ["天津","tj","jy.tj","whly.tj","www.tj"],
  ["河北","hb","jyt.hebei","whly.hebei","www.hebei"],
  ["山西","sx","jyt.shanxi","wlt.shanxi","www.shanxi"],
  ["内蒙古","nmg","jyt.nmg","wlt.nmg","www.nmg"],
  ["辽宁","ln","jyt.ln","whly.ln","www.ln"],
  ["吉林","jl","jyt.jl","whhlyt.jl","www.jl"],
  ["黑龙江","hlj","jyt.hlj","wlt.hlj","www.hlj"],
  ["上海","sh","edu.sh","whlyj.sh","www.shanghai"],
  ["江苏","js","jyt.jiangsu","wlt.jiangsu","www.jiangsu"],
  ["浙江","zj","jyt.zj","ct.zj","www.zj"],
  ["安徽","ah","jyt.ah","ct.ah","www.ah"],
  ["福建","fj","jyt.fujian","wlt.fujian","www.fujian"],
  ["江西","jx","jyt.jiangxi","dct.jiangxi","www.jiangxi"],
  ["山东","sd","edu.shandong","whhly.shandong","www.shandong"],
  ["河南","hn","jyt.henan","hct.henan","www.henan"],
  ["湖北","hb_7730","jyt.hubei","wlt.hubei","www.hubei"],
  ["湖南","hn_7731","jyt.hunan","whhlyt.hunan","www.hunan"],
  ["广东","gd","edu.gd","whly.gd","www.gd"],
  ["广西","gx","jyt.gxzf","wlt.gxzf","www.gxzf"],
  ["海南","hn_7734","edu.hainan","lwt.hainan","www.hainan"],
  ["重庆","cq","jw.cq","whlyw.cq","www.cq"],
  ["四川","sc","edu.sc","wlt.sc","www.sc"],
  ["贵州","gz","jyt.guizhou","whhly.guizhou","www.guizhou"],
  ["云南","yn","jyt.yn","dct.yn","www.yn"],
  ["西藏","xz","edu.xizang","wlt.xizang","www.xizang"],
  ["陕西","sx_7740","jyt.shaanxi","whhlyt.shaanxi","www.shaanxi"],
  ["甘肃","gs","jyt.gansu","wlt.gansu","www.gansu"],
  ["青海","qh","jyt.qinghai","whlyt.qinghai","www.qinghai"],
  ["宁夏","nx","jyt.nx","whhlyt.nx","www.nx"],
  ["新疆","xj","jyt.xinjiang","wlt.xinjiang","www.xinjiang"],
] as const;
export const mctBase = "https://www.mct.gov.cn/whzx/";
export const offices = regions.flatMap(([region, , edu, travel, gov]) => [
  {region, source: region + "教育部门", url: "https://" + edu + ".gov.cn/"},
  {region, source: region + "政府门户", url: "https://" + gov + ".gov.cn/"},
  {region, source: region + "文旅部门", url: "https://" + travel + ".gov.cn/"},
]);
export function provinceOf(label: string) {
  return regions.find(([name]) => label.startsWith(name))?.[0] || label || "地区未标注";
}
