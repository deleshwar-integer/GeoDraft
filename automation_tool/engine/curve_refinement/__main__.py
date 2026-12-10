"""Run the independent curve refinement CLI on a saved drafting folder."""
import argparse
import json
from pathlib import Path

from engine.curve_refinement.review import export_approved, run_fingerprint
from engine.curve_refinement.service import Config, refine


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("refine")
    run.add_argument("--run", type=Path, required=True)
    run.add_argument("--imagery", type=Path)
    run.add_argument("--allow-imagery-analysis", action="store_true")
    run.add_argument("--source")
    run.add_argument("--config", type=Path)
    run.add_argument("--output", type=Path, required=True)
    export = commands.add_parser("export")
    export.add_argument("--run", type=Path, required=True)
    export.add_argument("--report", type=Path, required=True)
    export.add_argument("--decisions", type=Path, required=True)
    export.add_argument("--output", type=Path, required=True)
    benchmark = commands.add_parser("benchmark")
    benchmark.add_argument("--report", type=Path, required=True)
    benchmark.add_argument("--references", type=Path, required=True)
    benchmark.add_argument("--tolerance-m", type=float, default=.10)
    benchmark.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        if hasattr(args, "run") and args.output.resolve().is_relative_to(args.run.resolve()):
            raise ValueError("Choose an output outside the base run folder.")
        if args.output.exists():
            raise ValueError("Choose a new output path.")
        if args.command == "benchmark":
            from engine.curve_refinement.benchmark import evaluate

            report = json.loads(args.report.read_bytes())
            references = json.loads(args.references.read_bytes())
            results = evaluate(report, references, args.tolerance_m)
            with args.output.open("x", encoding="utf-8") as stream:
                json.dump(results, stream, indent=2, allow_nan=False)
                stream.write("\n")
            return
        if args.command == "refine":
            if args.imagery and not args.allow_imagery_analysis:
                raise ValueError("Confirm that the orthophoto permits analysis with --allow-imagery-analysis.")
            config = Config(**json.loads(args.config.read_bytes())) if args.config else Config()
            fingerprint = run_fingerprint(args.run)
            report = refine(args.run, args.imagery, config, source=args.source)
            if fingerprint != run_fingerprint(args.run):
                raise ValueError("The saved base run changed while processing.")
            report["base_run_fingerprint"] = fingerprint
            with args.output.open("x", encoding="utf-8") as stream:
                json.dump(report, stream, indent=2, ensure_ascii=False, allow_nan=False)
                stream.write("\n")
            print(json.dumps(report["summary"], indent=2))
        else:
            report = json.loads(args.report.read_bytes())
            decisions = json.loads(args.decisions.read_bytes())
            drawing = export_approved(args.run, report, decisions)
            with args.output.open("xb") as stream:
                stream.write(drawing)
    except (ValueError, OSError, KeyError, TypeError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
