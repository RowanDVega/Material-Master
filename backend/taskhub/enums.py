"""Fixed vocabularies shared by the API, the UI and the AI prompts.

Every value here is stored as a short code in the database. Labels are for display only;
changing a label never requires a data migration.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Category:
    code: str
    name: str
    definition: str


# The 12 standard object categories (confirmed by the product owner on 2026-10-31).
# The set is closed: no additions, renames or an "other" bucket. Order breaks ties —
# the first category whose definition fits wins.
CATEGORIES: tuple[Category, ...] = (
    Category("sets", "跨类组合套装", "多个可独立使用、分属不同类别的成品作为一个套装建档。普通包装、配件不构成跨类套装；同类套装仍归该类。"),
    Category("food_props", "食品仿真道具", "所有食品、食材、饮品、饲料的仿真替代品，统一使用塑料道具，不使用真实食物。苹果、蛋糕、茶叶、米饭等名称也按塑料食品道具理解；空杯、餐具不属此类。"),
    Category("materials", "原料与制剂", "按材料、物质、配方管理的原料或制剂，如木料、布料、纸张、胶水、涂料、洗涤剂、药品；不含食品或有明确成品功能的物件。"),
    Category("parts", "零部件与连接件", "用于构成、连接、固定、替换其他产品部分的独立物料，如螺丝、铰链、刀片、电池、电线、胶带、接头；完整设备不属此类。"),
    Category("wearables", "穿戴用品", "设计为穿戴于人或动物身体的成品，如衣服、鞋、手套、眼镜、首饰、项圈。"),
    Category("covers", "覆盖与铺垫用品", "以覆盖、遮挡、包覆、铺垫为主要功能的成品，如被子、窗帘、桌布、杯垫、地垫、防尘罩；擦拭用毛巾归工具。"),
    Category("containers", "容器与包装", "主要用于容纳、收存、包装的杯、碗、瓶、袋、盒、桶、箱包、封闭收纳柜。量杯/保温杯亦属此类；主动加热加工的电热壶、电饭煲归工具设备。"),
    Category("supports", "支承与承载用品", "主要用于支承、放置、悬挂人或物品的桌、椅、床架、开放置物架、支架、挂钩；封闭收纳空间归容器，主动运输设备归工具。"),
    Category("tools", "工具与设备", "主要用于操作、加工、清洁、测量、书写、计算、通信、运输、能量转换的工具设备，如各种钳子剪刀、笔、橡皮、尺子、订书机、空白笔记本、毛巾、手机、电器、车辆。所有文具归本类。"),
    Category("information", "信息与展示载体", "主要保存传达展示已有信息的书籍、地图、照片、标牌、画作、相框；空白记录本归工具。"),
    Category("toys", "玩具与装饰物", "以游戏娱乐观赏为主的积木、玩偶、仿真花、摆件、棋具。食品仿真品优先归食品仿真道具；具有实际工具功能的产品优先按前类。"),
    Category("objects", "通用实物", "明确不满足以上任何定义的非生物实物，例如无加工/观赏用途的普通拾取石块。信息不足不是使用本类的理由。"),
)
CATEGORY_BY_CODE = {c.code: c for c in CATEGORIES}
CATEGORY_RULES = (
    "类别集合固定，禁止新增、重命名、细分。依据物料本体原本设计功能，不按当前任务用途。"
    "按目录顺序判断，首个符合定义的类别生效。活体生物不支持作为道具；仿真动物植物归玩具与装饰物。"
)
FOOD_NOTICE = "食品道具政策：统一使用塑料仿真道具。历史名称及购买链接仅供追溯，需核验或更换为塑料道具。"

STRUCTURES: dict[str, str] = {
    "rigid": "刚体",
    "single_hinge": "单铰链体",
    "multi_hinge": "多铰链体",
    "single_slide": "单抽拉体",
    "multi_slide": "多抽拉体",
    "screw": "旋拧体",
    "assembly": "拼接体",
    "flexible": "柔性体",
    "compound": "复合机构体",
    "other": "其他",
}

# Task lifecycle. One field replaces the legacy trio state/review_state/publication_state.
TASK_STATUSES: dict[str, str] = {
    "draft": "草稿",
    "in_review": "待审核",
    "on_hold": "待定",
    "rejected": "已退回",
    "approved": "待发布",
    "published": "已发布",
}
REVIEW_STATUSES: dict[str, str] = {
    "pending": "待审核",
    "on_hold": "待定",
    "approved": "通过",
    "rejected": "退回",
    "withdrawn": "已撤回",
    "superseded": "已被新版本取代",
}
OPEN_REVIEW_STATUSES = ("pending", "on_hold")

DEFAULT_UNIT = "件"
