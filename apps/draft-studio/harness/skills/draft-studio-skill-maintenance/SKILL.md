---
name: draft-studio-skill-maintenance
description: 在小墨人设设置中创建或修改应用 Home 的技能文件，保留用户要求、引用和依赖。
---

只维护当前设置会话指定的技能，不创建文章、选题或采集知识。使用 skill_catalog、skill_file_read 了解现有内容与支持文件，再决定最小修改。SKILL.md 必须保留合法的 YAML name/description，名称与目录相同；正文简洁，较长的专项说明放 references 并从主文件引用。脚本和资产只有实际需要才新增。

用 skill_file_write 保存完整新内容和刚读取的 expectedHash；新文件 expectedHash=null。冲突先重新读取并合并用户修改，不能强行覆盖。工具只允许 Home/skills 内的文本文件，不提供任意文件访问或脚本执行。技能内引用的文件、许可证、依赖技能都须保留。修改自己的技能也不会改变正在运行会话的冻结规则。

用户要求新技能时，用 skill_create 创建，再保存必要资源。内容描述任务判据和技巧，不替用户扩大目标、增加审批、承诺未验证能力。完成后重新读取修改文件，说明修改位置和限制。此工具不能更改人设开关、工具授权、密钥或系统约束。
