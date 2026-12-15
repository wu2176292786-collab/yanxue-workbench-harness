/**
 * 质量门用到的行业标准值。放在一处，按部署可改（环境变量），不散在规则里。
 * 师生比的默认值沿用同事的 YanxueAgent 项目：小学 1:15，中学 1:20。
 */
const positive = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export function standards() {
  return {
    /** 每名带队教师最多带多少名学生。 */
    ratio: { primary: positive('YX_RATIO_PRIMARY', 15), secondary: positive('YX_RATIO_SECONDARY', 20) },
  };
}
