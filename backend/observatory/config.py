"""Shared storage on Toolforge buildpack containers and conventional installs."""
import os
from pathlib import Path


def data_home():
    if os.environ.get("TOOL_DATA_DIR"):
        return Path(os.environ["TOOL_DATA_DIR"])
    tool_home = Path("/data/project/wikimedia-retention")
    return tool_home if tool_home.is_dir() else Path.home()
