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


# Everyday product categories (2026-11 redesign, replacing the abstract 12-class functional scheme).
# Think "which shelf would a shop put it on". Classify by what the item is, not what a task uses it for.
# Codes are stored in the database; names and definitions can change freely.
CATEGORIES: tuple[Category, ...] = (
    Category("food", "食品饮料", "吃的喝的：食物、零食、饮料、调味品、食材。一律用塑料仿真道具。"),
    Category("kitchen", "厨房餐具", "锅、刀、砧板、碗盘杯、筷勺、茶具酒具、饭盒保鲜盒、厨房小工具。"),
    Category("cleaning", "清洁用品", "扫把拖把、抹布刷子、清洁剂、洗衣用品、垃圾袋、纸巾。"),
    Category("personal_care", "个护美妆", "牙具、洗护用品、护肤品、化妆品和化妆工具、梳子、指甲剪、剃须刀。"),
    Category("clothing", "服饰配件", "衣裤鞋袜、帽子、包、钱包、首饰、手表、发饰、眼镜。"),
    Category("home", "家居收纳", "置物架、收纳盒/箱、托盘、展示架、衣架挂钩、毛巾、杯垫桌布等家用杂项。"),
    Category("decor", "装饰摆件", "仿真花草、摆件、相框、花瓶、挂饰、鱼缸造景。"),
    Category("stationery", "文具办公", "笔、本子、纸、尺子、胶水胶带、标签、订书机、文件夹、计算器、印章。"),
    Category("art", "美术手工", "颜料画笔、调色板、彩纸卡纸、黏土、毛毡毛线、热熔胶、针线等手工材料。"),
    Category("books", "书刊卡片", "书、杂志、字典、相册、卡片、证件、票据、照片、地图、桌牌价签。"),
    Category("electronics", "数码家电", "手机电脑及配件、耳机音箱、数据线电池、灯、存储卡、钟表、各类家用电器。"),
    Category("tools", "五金工具", "钳子扳手螺丝刀、锯锤、卷尺、螺丝钉子、电线扎带、水管龙头、锁和钥匙。"),
    Category("packaging", "包装材料", "纸箱、包装袋、外卖餐盒、气泡膜、填充纸、缠绕膜、封口贴、护角、吊牌。"),
    Category("toys", "玩具文娱", "玩具、积木拼图、棋牌桌游、乐器、球类和运动用品。"),
    Category("health", "医疗保健", "药品、创可贴纱布、血压计体温计、药盒、耳塞、护具。"),
    Category("pets", "宠物用品", "宠物粮、食盆水碗、宠物玩具、笼子航空箱、牵引绳、猫砂、鱼缸。"),
    Category("garden", "园艺", "花盆、土、种子、植物、浇水壶、园艺铲剪、插花用品。"),
    Category("lab", "实验教具", "烧杯量筒试管、测量仪器、电学光学器材、教学模型。"),
    Category("other", "其他", "确实放不进以上任何一类时才用。"),
)
CATEGORY_BY_CODE = {c.code: c for c in CATEGORIES}
CATEGORY_RULES = (
    "按物品本身是什么来分（想象商店会把它摆在哪个货架），不按任务里的用途。"
    "套装按主体物品归类。活体动物不支持作为道具；仿真花草归装饰摆件，真实植物归园艺。"
)
FOOD_NOTICE = "食品统一用塑料仿真道具。名称和购买链接只作参考，采购时请换成对应的仿真品。"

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
