"""Icons for areas and scenes.

The keys name small illustrations drawn by the frontend (frontend/src/ui/glyphs.tsx). The backend only
stores and validates the key; `guess` picks a sensible default from the name so new places get an icon
without anyone choosing one.
"""

PLACE_ICONS: tuple[str, ...] = (
    # areas / themes
    "office", "shipping", "garden", "baby", "pets", "repair", "lab", "boardgame", "cleaning", "beauty", "art",
    "reading", "retail", "music", "dining",
    # rooms and shops
    "desk", "meeting", "storage", "dorm", "living", "computer_room", "flower_shop", "balcony", "nursery",
    "pet_shop", "chem_lab", "physics_lab", "game_store", "laundry", "bathroom", "shoe_store", "cosmetics_store",
    "vanity", "barber", "nail_salon", "craft_room", "bookstore", "study", "library", "classroom", "grocery",
    "supermarket", "snack_shop", "music_room", "kitchen", "breakfast", "hotpot", "restaurant", "tea_room",
    "bakery", "place",
)

# First match wins, so specific words come before general ones.
_RULES: tuple[tuple[tuple[str, ...], str], ...] = (
    (("快递", "驿站", "寄送", "包装"), "shipping"),
    (("花店",), "flower_shop"),
    (("园艺", "花艺"), "garden"),
    (("阳台",), "balcony"),
    (("婴", "幼儿", "母婴"), "nursery"),
    (("宠物用品店", "宠物店"), "pet_shop"),
    (("宠物",), "pets"),
    (("化学",), "chem_lab"),
    (("物理",), "physics_lab"),
    (("实验",), "lab"),
    (("桌游店",), "game_store"),
    (("游戏", "桌游", "棋"), "boardgame"),
    (("洗衣",), "laundry"),
    (("浴室", "卫生间", "洗手间"), "bathroom"),
    (("清洁", "洗护"), "cleaning"),
    (("鞋",), "shoe_store"),
    (("化妆品",), "cosmetics_store"),
    (("梳妆",), "vanity"),
    (("理发", "美发"), "barber"),
    (("美甲",), "nail_salon"),
    (("美妆",), "beauty"),
    (("手工",), "craft_room"),
    (("美术", "画室"), "art"),
    (("书店",), "bookstore"),
    (("图书馆",), "library"),
    (("书房",), "study"),
    (("计算机", "机房", "电脑"), "computer_room"),
    (("音乐", "琴"), "music_room"),
    (("自习", "教室", "学校"), "classroom"),
    (("阅读", "学习"), "reading"),
    (("会议",), "meeting"),
    (("办公室", "办公区", "工位"), "desk"),
    (("办公", "数码"), "office"),
    (("宿舍",), "dorm"),
    (("客厅", "起居"), "living"),
    (("储藏", "仓库", "库房"), "storage"),
    (("工具", "维修", "整理"), "repair"),
    (("杂货",), "grocery"),
    (("超市", "便利店"), "supermarket"),
    (("零食", "糖果"), "snack_shop"),
    (("零售", "商品", "商店", "收银"), "retail"),
    (("早餐",), "breakfast"),
    (("火锅",), "hotpot"),
    (("面包", "烘焙", "蛋糕"), "bakery"),
    (("茶水", "茶歇", "咖啡"), "tea_room"),
    (("厨房",), "kitchen"),
    (("餐厅", "食堂", "自助"), "restaurant"),
    (("餐", "厨"), "dining"),
)

# Area names describe themes, so they map to the theme icons rather than room icons.
_AREA_THEME = {"nursery": "baby", "laundry": "cleaning", "bathroom": "cleaning", "music_room": "music",
               "craft_room": "art", "classroom": "reading", "desk": "office", "computer_room": "office",
               "shipping": "shipping", "kitchen": "dining", "restaurant": "dining", "tea_room": "dining",
               "barber": "beauty", "vanity": "beauty", "pet_shop": "pets", "flower_shop": "garden",
               "chem_lab": "lab", "physics_lab": "lab", "game_store": "boardgame", "supermarket": "retail",
               "grocery": "retail", "snack_shop": "retail", "storage": "repair", "balcony": "garden"}


def guess(name: str, *, area: bool = False) -> str:
    for words, key in _RULES:
        if any(w in name for w in words):
            return _AREA_THEME.get(key, key) if area else key
    return "place"


def valid(key: object) -> str | None:
    return key if isinstance(key, str) and key in PLACE_ICONS else None
