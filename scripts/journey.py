"""Count the recorded sessions and write the numbers the Journey page shows.

    python3 scripts/journey.py

Each session is one Chords-Web CSV in data/raw/, named by its date. The raw
data stays out of git, so run this after adding a recording and commit
_data/journey.json.
"""

import argparse
import json
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--raw", type=Path, default=Path("data/raw"))
    parser.add_argument("--out", type=Path, default=Path("_data/journey.json"))
    args = parser.parse_args()

    sessions = sorted(p.stem for p in args.raw.glob("*.csv"))
    data = {"sessions": len(sessions)}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(data, indent=2) + "\n")
    print(f"{len(sessions)} session(s): {', '.join(sessions) or 'none'} -> {args.out}")


if __name__ == "__main__":
    main()
