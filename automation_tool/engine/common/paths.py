"""Filesystem locations shared across the project."""
from pathlib import Path

# engine/common/paths.py -> engine/common -> engine -> project root
PROJECT_ROOT = Path(__file__).resolve().parents[2]
