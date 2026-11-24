/**
 * Small two-part illustrations for categories and places: a main icon plus a little companion
 * (汉堡 + 可乐, 锅 + 餐具 …) on a soft tinted tile. Built from lucide so strokes match the rest of the UI.
 */
import type { CSSProperties } from "react";
import {
  Apple, Archive, Atom, Baby, Backpack, Bandage, Bath, BedDouble, Bone, BookOpen, Box, CakeSlice, Candy,
  ChefHat, Coffee, CookingPot, Croissant, CupSoda, Dices, Flame, FlaskConical, Flower, Flower2, Footprints, Frame,
  GraduationCap, Hamburger, Hammer, Hand, IdCard, Keyboard, Lamp, Laptop, Library, Lightbulb, type LucideIcon, Magnet,
  MapPin, Microscope, Monitor, Music, NotebookPen, Package, Paintbrush, Palette, Paperclip, PawPrint, PencilLine,
  Piano, Pill, Plug, Presentation, Ribbon, Ruler, ScanBarcode, School, Scissors, Shapes, Shirt, ShoppingBasket,
  ShoppingCart, ShowerHead, Shovel, Smartphone, Sofa, Soup, Sparkles, SprayCan, Sprout, Store, Sun, Tag, TestTube,
  ToyBrick, Truck, Tv, Users, Utensils, UtensilsCrossed, WashingMachine, Wine, Wrench, Glasses, Droplets,
} from "lucide-react";
import { cx, Tip } from "./core";

type Tone = "orange" | "amber" | "rose" | "sky" | "teal" | "emerald" | "violet" | "stone" | "brown";
const TONES: Record<Tone, [bg: string, fg: string]> = {
  orange: ["#fbe6d8", "#b4532a"], amber: ["#f7ebcd", "#97680c"], rose: ["#f8e0e0", "#ad3f4e"],
  sky: ["#e0eaf5", "#2f6690"], teal: ["#d9eee8", "#2a7566"], emerald: ["#e2efd9", "#4a7a2e"],
  violet: ["#ebe5f5", "#6a4c9c"], stone: ["#ebe7dd", "#5f5a4f"], brown: ["#efe2d3", "#86593a"],
};

interface Def { main: LucideIcon; sub?: LucideIcon; tone: Tone; label?: string }

export const CATEGORY_GLYPHS: Record<string, Def> = {
  food: { main: Hamburger, sub: CupSoda, tone: "orange" },
  kitchen: { main: CookingPot, sub: Utensils, tone: "amber" },
  cleaning: { main: SprayCan, sub: Sparkles, tone: "sky" },
  personal_care: { main: Bath, sub: Droplets, tone: "teal" },
  clothing: { main: Shirt, sub: Glasses, tone: "violet" },
  home: { main: Archive, sub: Lamp, tone: "brown" },
  decor: { main: Flower, sub: Frame, tone: "rose" },
  stationery: { main: PencilLine, sub: Ruler, tone: "sky" },
  art: { main: Palette, sub: Paintbrush, tone: "violet" },
  books: { main: BookOpen, sub: IdCard, tone: "amber" },
  electronics: { main: Smartphone, sub: Plug, tone: "sky" },
  tools: { main: Wrench, sub: Hammer, tone: "stone" },
  packaging: { main: Package, sub: Tag, tone: "brown" },
  toys: { main: ToyBrick, sub: Dices, tone: "orange" },
  health: { main: Pill, sub: Bandage, tone: "rose" },
  pets: { main: PawPrint, sub: Bone, tone: "amber" },
  garden: { main: Sprout, sub: Shovel, tone: "emerald" },
  lab: { main: FlaskConical, sub: Microscope, tone: "teal" },
  other: { main: Shapes, tone: "stone" },
};

export const PLACE_GLYPHS: Record<string, Def> = {
  office: { main: Laptop, sub: Paperclip, tone: "sky", label: "办公数码" },
  shipping: { main: Package, sub: Truck, tone: "brown", label: "包装寄送" },
  garden: { main: Flower2, sub: Sprout, tone: "emerald", label: "园艺花艺" },
  baby: { main: Baby, sub: ToyBrick, tone: "rose", label: "婴幼儿" },
  pets: { main: PawPrint, sub: Bone, tone: "amber", label: "宠物" },
  repair: { main: Wrench, sub: Hammer, tone: "stone", label: "整理维修" },
  lab: { main: FlaskConical, sub: Atom, tone: "teal", label: "实验" },
  boardgame: { main: Dices, sub: Users, tone: "violet", label: "桌游" },
  cleaning: { main: SprayCan, sub: Sparkles, tone: "sky", label: "清洁洗护" },
  beauty: { main: Sparkles, sub: Scissors, tone: "rose", label: "美妆美发" },
  art: { main: Palette, sub: Paintbrush, tone: "violet", label: "美术" },
  reading: { main: BookOpen, sub: GraduationCap, tone: "amber", label: "阅读学习" },
  retail: { main: Store, sub: ShoppingCart, tone: "orange", label: "零售" },
  music: { main: Music, sub: Piano, tone: "violet", label: "音乐" },
  dining: { main: UtensilsCrossed, sub: Coffee, tone: "orange", label: "餐厨茶歇" },
  desk: { main: Monitor, sub: Coffee, tone: "sky", label: "办公桌" },
  meeting: { main: Presentation, sub: Users, tone: "sky", label: "会议室" },
  storage: { main: Archive, sub: Box, tone: "brown", label: "储藏室" },
  dorm: { main: BedDouble, sub: Backpack, tone: "violet", label: "宿舍" },
  living: { main: Sofa, sub: Tv, tone: "brown", label: "客厅" },
  computer_room: { main: Monitor, sub: Keyboard, tone: "sky", label: "机房" },
  flower_shop: { main: Flower, sub: Store, tone: "rose", label: "花店" },
  balcony: { main: Sun, sub: Sprout, tone: "amber", label: "阳台" },
  nursery: { main: Baby, sub: BedDouble, tone: "rose", label: "婴儿房" },
  pet_shop: { main: PawPrint, sub: Store, tone: "amber", label: "宠物店" },
  chem_lab: { main: FlaskConical, sub: TestTube, tone: "teal", label: "化学实验室" },
  physics_lab: { main: Magnet, sub: Lightbulb, tone: "teal", label: "物理实验室" },
  game_store: { main: Dices, sub: Store, tone: "violet", label: "桌游店" },
  laundry: { main: WashingMachine, sub: Shirt, tone: "sky", label: "洗衣房" },
  bathroom: { main: ShowerHead, sub: Bath, tone: "teal", label: "浴室" },
  shoe_store: { main: Footprints, sub: Store, tone: "brown", label: "鞋店" },
  cosmetics_store: { main: Sparkles, sub: Store, tone: "rose", label: "化妆品店" },
  vanity: { main: Sparkles, sub: Droplets, tone: "rose", label: "梳妆台" },
  barber: { main: Scissors, sub: Sparkles, tone: "stone", label: "理发店" },
  nail_salon: { main: Hand, sub: Sparkles, tone: "rose", label: "美甲店" },
  craft_room: { main: Scissors, sub: Ribbon, tone: "violet", label: "手工教室" },
  bookstore: { main: BookOpen, sub: Store, tone: "amber", label: "书店" },
  study: { main: Lamp, sub: BookOpen, tone: "amber", label: "书房" },
  library: { main: Library, sub: ScanBarcode, tone: "amber", label: "图书馆" },
  classroom: { main: School, sub: NotebookPen, tone: "sky", label: "教室" },
  grocery: { main: ShoppingBasket, sub: Apple, tone: "emerald", label: "杂货店" },
  supermarket: { main: ShoppingCart, sub: Store, tone: "orange", label: "超市" },
  snack_shop: { main: Candy, sub: Store, tone: "rose", label: "零食店" },
  music_room: { main: Piano, sub: Music, tone: "violet", label: "音乐教室" },
  kitchen: { main: CookingPot, sub: ChefHat, tone: "amber", label: "厨房" },
  breakfast: { main: Croissant, sub: Coffee, tone: "amber", label: "早餐店" },
  hotpot: { main: Soup, sub: Flame, tone: "orange", label: "火锅店" },
  restaurant: { main: UtensilsCrossed, sub: Wine, tone: "orange", label: "餐厅" },
  tea_room: { main: Coffee, sub: CupSoda, tone: "brown", label: "茶水间" },
  bakery: { main: CakeSlice, sub: Croissant, tone: "amber", label: "面包店" },
  place: { main: MapPin, tone: "stone", label: "通用" },
};

const SIZES = { xs: [20, 12, 0], sm: [26, 15, 10], md: [32, 18, 12], lg: [44, 24, 15] } as const;
export type GlyphSize = keyof typeof SIZES;

function Glyph({ def, size = "sm", className, title }: { def: Def; size?: GlyphSize; className?: string; title?: string }) {
  const [box, main, sub] = SIZES[size];
  const [bg, fg] = TONES[def.tone];
  // the companion icon only reads from the small size up; the tiniest tiles show the main icon alone
  const Main = def.main, Sub = size === "xs" ? undefined : def.sub;
  const shift = Sub ? Math.round(box * 0.08) : 0;
  const style: CSSProperties = { width: box, height: box, background: bg, color: fg };
  return (
    <span title={title} className={cx("relative inline-grid shrink-0 place-items-center rounded-[30%]", className)} style={style} aria-hidden={!title}>
      <Main size={main} strokeWidth={1.9} style={shift ? { transform: `translate(-${shift}px, -${shift}px)` } : undefined} />
      {Sub && (
        <span className="absolute grid place-items-center rounded-full"
          style={{ right: Math.round(box * 0.04), bottom: Math.round(box * 0.04), width: sub + 3, height: sub + 3, background: bg }}>
          <Sub size={sub} strokeWidth={2.2} />
        </span>
      )}
    </span>
  );
}

export function CategoryGlyph({ code, size, className }: { code: string; size?: GlyphSize; className?: string }) {
  return <Glyph def={CATEGORY_GLYPHS[code] ?? CATEGORY_GLYPHS.other} size={size} className={className} />;
}

export function PlaceGlyph({ icon, size, className }: { icon?: string | null; size?: GlyphSize; className?: string }) {
  return <Glyph def={PLACE_GLYPHS[icon || "place"] ?? PLACE_GLYPHS.place} size={size} className={className} />;
}

/** Grid picker for an area/scene icon. */
export function PlaceIconPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="grid grid-cols-8 gap-1.5">
      {Object.entries(PLACE_GLYPHS).map(([key, def]) => (
        <Tip key={key} text={def.label} delay={450}>
        <button type="button" onClick={() => onChange(key)}
          className={cx("grid place-items-center rounded-xl p-1.5 transition-colors",
            key === value ? "bg-accent-soft ring-2 ring-accent" : "hover:bg-sunken")}>
          <Glyph def={def} size="md" />
        </button>
        </Tip>
      ))}
    </div>
  );
}
