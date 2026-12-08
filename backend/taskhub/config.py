"""Runtime settings, read once from environment variables.

The ops script loads a private env file (never committed) before starting the server.
"""
import os
from dataclasses import dataclass, field
from pathlib import Path


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


@dataclass
class Settings:
    database_url: str = "postgresql+psycopg://taskhub@127.0.0.1:55433/taskhub"
    files_dir: Path = Path("./var/files")
    frontend_dir: Path = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    # Extra origins allowed to send writes (besides the page's own origin).
    allowed_origins: tuple[str, ...] = ()
    glm_api_url: str = "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions"
    glm_model: str = ""
    glm_api_key: str = field(default="", repr=False)
    # "gpt" (default): ask GPT through the codex CLI first and fall back to GLM if it fails; "glm": GLM only.
    ai_provider: str = "gpt"
    codex_bin: str = ""
    gpt_model: str = "gpt-6.2-sol"
    # Extra roots from which bound video/mesh paths may be served (read-only).
    asset_roots: tuple[Path, ...] = ()
    review_claim_minutes: int = 60
    # Fetch 示范照片 from purchase links in the background (off in tests).
    demo_photo_sweep: bool = False
    session_days: int = 7
    storage_boxes: tuple[str, ...] = ("A1", "A2", "A3", "A4", "A5", "B1", "C1", "C2")
    # 3D Mesh asset & refinement workbench settings (test-isolated defaults; production set in from_env).
    mesh_assets_dir: Path = Path("./var/mesh")
    mesh_scan_dirs: tuple[Path, ...] = ()
    mesh_raw_dirs: tuple[Path, ...] = ()
    mesh_refine_dir: Path = Path("./var/refine")
    mesh_venv_python: Path = Path("./var/venv/bin/python")
    mesh_dry_run_rework: int = 0

    @property
    def ai_enabled(self) -> bool:
        return self.gpt_ready or self.glm_ready

    @property
    def glm_ready(self) -> bool:
        return bool(self.glm_api_key and self.glm_model)

    @property
    def gpt_ready(self) -> bool:
        return self.ai_provider == "gpt" and bool(self.codex_bin and self.gpt_model) and Path(self.codex_bin).is_file()

    @classmethod
    def from_env(cls) -> "Settings":
        defaults = cls()
        roots = tuple(Path(p) for p in _env("TASKHUB_ASSET_ROOTS").split(":") if p)
        origins = tuple(o for o in _env("TASKHUB_ALLOWED_ORIGINS").split(",") if o)
        storage_boxes = _env("TASKHUB_STORAGE_BOXES", ",".join(defaults.storage_boxes))
        default_raw = (
            "/home/ubuntu/dyh/3D_mesh_migrate/results/final_20261201_block/models:"
            "/home/ubuntu/dyh/3D_mesh_migrate/results/final_20261201_bare/models"
        )
        mesh_scan = tuple(Path(p) for p in _env("TASKHUB_MESH_SCAN_DIRS", "/home/ubuntu/dyh").split(":") if p)
        mesh_raw = tuple(Path(p) for p in _env("TASKHUB_MESH_RAW_DIRS", default_raw).split(":") if p)
        return cls(
            database_url=_env("TASKHUB_DATABASE_URL", defaults.database_url),
            files_dir=Path(_env("TASKHUB_FILES_DIR", str(defaults.files_dir))),
            frontend_dir=Path(_env("TASKHUB_FRONTEND_DIR", str(defaults.frontend_dir))),
            allowed_origins=origins,
            storage_boxes=tuple(dict.fromkeys(box.strip() for box in storage_boxes.split(",") if box.strip())),
            glm_api_url=_env("GLM_API_URL", defaults.glm_api_url),
            glm_model=_env("GLM_MODEL"),
            glm_api_key=_env("GLM_API_KEY"),
            ai_provider=_env("AI_PROVIDER", defaults.ai_provider).lower(),
            codex_bin=_env("CODEX_BIN"),
            gpt_model=_env("GPT_MODEL", defaults.gpt_model),
            asset_roots=roots,
            demo_photo_sweep=_env("TASKHUB_DEMO_PHOTO_SWEEP", "1") != "0",
            mesh_assets_dir=Path(_env("TASKHUB_MESH_ASSETS_DIR", "/mnt/nas/mesh")),
            mesh_scan_dirs=mesh_scan,
            mesh_raw_dirs=mesh_raw,
            mesh_refine_dir=Path(_env("TASKHUB_MESH_REFINE_DIR", "/home/ubuntu/dyh/refine")),
            mesh_venv_python=Path(_env("TASKHUB_MESH_VENV_PYTHON", "/home/ubuntu/dyh/3D_mesh_migrate/venv/bin/python")),
            mesh_dry_run_rework=int(_env("TASKHUB_MESH_DRY_RUN_REWORK", "0") or 0),
        )
