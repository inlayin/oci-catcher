import type { TaskConfig } from "../types";

export function resourceProblems(config: TaskConfig, requireAll = false): Record<string, string> {
  const errors: Record<string, string> = {};
  const identifiers = [
    ["compartment", config.compartmentId, /^ocid1\.(tenancy|compartment)\./, "请填写 Tenancy OCID（根区间）或 Compartment OCID，不是 User OCID。"],
    ["subnet", config.subnetId, /^ocid1\.subnet\./, "请复制子网的完整 OCID（ocid1.subnet.…），不是 VCN ID。"],
    ["image", config.imageId, /^ocid1\.image\./, "请复制镜像的完整 OCID（ocid1.image.…），或运行自动填写。"],
  ] as const;
  for (const [field, raw, prefix, message] of identifiers) {
    const value = raw.trim();
    if (!value) {
      if (requireAll) errors[field] = field === "compartment" ? "请选择资源区间，或点击「使用根区间」。" : "尚未填写，请先运行「自动填写」或手动复制 OCID。";
      continue;
    }
    if (!prefix.test(value) || value.split(".").length !== 5 || !value.split(".")[4] || /\s|…|\.\.\./.test(value)) {
      errors[field] = message;
      continue;
    }
    if (field !== "compartment") {
      const region = value.split(".")[3];
      // Older OCIDs can contain short region codes; do not guess their mapping.
      if (region?.includes("-") && config.region && region !== config.region) {
        errors[field] = `该资源属于 ${region}，当前区域是 ${config.region}。请切换区域或重新自动填写。`;
      }
    }
  }
  if (requireAll && !config.availabilityDomains.some(ad => !config.disabledAvailabilityDomains.includes(ad))) {
    errors.ad = "请自动读取可用域，并至少启用一个用于创建实例。";
  }
  if (requireAll && !config.sshKeyFile.trim()) errors.ssh = "请填写本机 SSH 公钥文件路径，或点击「生成 / 检查」。";
  return errors;
}
