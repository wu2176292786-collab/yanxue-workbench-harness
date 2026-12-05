"""Run only this package's vendored Office modules with an isolated Python interpreter.

Trimmed from @eduwork/dsh-artifact-services@0.3.4: the study-manual thin layer
keeps the DOCX writer and validator only. Spreadsheets, presentations, PDFs,
speech, media and transcription modules are deliberately not vendored.
"""
import runpy
import sys
from pathlib import Path

module = sys.argv.pop(1)
allowed = {
    "documents": {"create_document", "inspect_document", "validate_document", "inspect_pdf_fonts"},
}
kind, _, command = module.partition(".")
if command not in allowed.get(kind, set()):
    raise SystemExit("Unsupported Office operation")
sys.path.insert(0, str(Path(__file__).resolve().parent))
runpy.run_module("dsh_office." + module, run_name="__main__")
