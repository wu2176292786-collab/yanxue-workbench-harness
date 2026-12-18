-- 实例就绪时平台配置的版本号（platform_meta.config_revision）。
-- 发布刷新改成收敛式：活跃连接中的实例不当场重建，版本戳落后即「欠新」，
-- 闲置清扫在连接排空后补刷。NULL 表示本功能上线前留下的行，视为落后。
ALTER TABLE instances ADD COLUMN config_revision integer;
