#!/usr/bin/env bash
# Sparse-clones the parts of WebQAmGaze (CC-BY 4.0) the evaluation needs
# (~220 MB): per-participant gaze JSON and the word bounding-box tables.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data
if [ ! -d data/webqamgaze/.git ]; then
  git clone --depth 1 --filter=blob:none --sparse https://github.com/tfnribeiro/WebQAmGaze.git data/webqamgaze
fi
cd data/webqamgaze
git sparse-checkout set --no-cone 'scripts/pre_processed_data/*.json' 'scripts/target_dataframes/*' 'scripts/*.ipynb'
echo "WebQAmGaze ready in data/webqamgaze"
