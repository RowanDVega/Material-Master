export type TaskStatus = "draft" | "in_review" | "on_hold" | "rejected" | "approved" | "published";
export type Collection = "none" | "ready" | "blocked" | "claimed" | "done";
export type PurchaseStatus = "none" | "pending" | "partial" | "ordering" | "covered" | "reuse" | "unsuitable";

export interface Ref { id: string; name: string }
export interface Page<T> { items: T[]; total: number; page: number; page_size: number }

export interface Issue { level: "error" | "warn"; material_id: string; text: string }

export interface TaskSummary {
  id: string; code: string; kind: "single" | "combo";
  name_zh: string; name_en: string;
  area: Ref | null; scene: Ref | null; submitter: string;
  status: TaskStatus; status_label: string; score: number | null; review_comment: string;
  step_count: number; material_count: number; member_count: number;
  combo: { id: string; code: string; name_zh: string } | null;
  collection: Collection; issues: Issue[];
  claimed_by: string; claimed_at: string | null; completed_at: string | null;
  has_video: boolean; archived: boolean; version: number; content_version: number;
  created_at: string; updated_at: string;
}

export interface TaskMaterialLine {
  material_id: string; code: string; name: string; category: string; structure: string; spec: string;
  requires_pose: boolean | null; quantity: number; unit: string; note: string; reuse: boolean;
  archived: boolean; unsuitable: boolean; purchase_status: PurchaseStatus;
}

export interface AiReview {
  score: number; decision: "approve" | "reject"; comment: string; duplicate_of: string;
  /** How hard it is to put the scene back between the 5 takes; absent on pre-reviews made before this rule. */
  reset_difficulty?: "easy" | "medium" | "hard";
  /** Model that wrote it, e.g. "glm-5.3" or "gpt-6.2-sol (medium, codex)"; absent on early GLM pre-reviews. */
  model?: string;
  content_version: number; at: string; stale: boolean;
}

export interface TaskDetail extends TaskSummary {
  notes: string; video_path: string; ai_review: AiReview | null;
  steps: { text_zh: string; text_en: string; member_id?: string; member_code?: string }[];
  materials: TaskMaterialLine[];
  members: TaskSummary[];
  video: { id: string; name: string; size: number; url: string } | null;
}

export interface MaterialSummary {
  id: string; code: string; name: string; category: string; category_label: string; category_review?: boolean;
  structure: string; structure_label: string; brand: string; spec: string; manager: string; memo: string;
  requires_pose: boolean | null; reusable: boolean; ordering?: boolean; unsuitable: boolean; unsuitable_reason: string;
  archived: boolean; merged_into_id: string | null;
  purchase: { status: PurchaseStatus; label: string; required: number; bought: number; outstanding: number };
  version: number; updated_at: string;
  photo_area_id?: string | null;
  storage_box?: string | null;
  storage_week?: number | null;
  parent_material_id?: string | null;
  has_children?: boolean;
  task_count?: number; link?: string | null; photo?: string | null; has_instance_photo?: boolean; similarity?: number; exact?: boolean;
  /** Set on a duplicate (merged) material: the material it reuses. */
  duplicate_of?: MaterialRef | null;
  task_link?: TaskLink;
}

export interface MaterialRef { id: string; code: string; name: string }
/** published: needed by published tasks · reuse: published tasks only reuse it · unpublished: only draft/review/rejected tasks · none: no task */
export interface TaskLink { state: "published" | "reuse" | "unpublished" | "none"; label: string; tasks: number }

export interface Area {
  id: string; name: string; description: string; icon: string; archived: boolean;
  scenes: { id: string; name: string; description: string; icon: string; task_count: number }[];
  stats: Partial<Record<TaskStatus | "total" | "claimed" | "done" | "materials" | "materials_outstanding", number>>;
}

export interface Meta {
  categories: { code: string; name: string; definition: string }[];
  structures: { code: string; name: string }[];
  task_statuses: Record<TaskStatus, string>;
  purchase_statuses: Record<string, string>;
  purchase_rule: string;
  ai_enabled: boolean;
}

export interface Account { id: string; username: string }

export interface MaterialFacets {
  total: number; review: number; duplicates?: number;
  category: Record<string, number>; purchase: Record<string, number>; structure: Record<string, number>;
  pose: Record<string, number>; manager: Record<string, number>;
}
