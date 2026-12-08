#!/usr/bin/env bash
# Vendors WebGazer 3.3.0 and the TF.js face models it needs.
# WebGazer hard-codes tfhub.dev model URLs, which now return 404, so the
# models are fetched from Kaggle (their new home) and the URLs rewritten to
# local paths. After this, the tracker needs no network access at runtime.
set -euo pipefail
cd "$(dirname "$0")/../public/vendor"
curl -sfL -o webgazer.js https://cdn.jsdelivr.net/npm/webgazer@3.3.0/dist/webgazer.js
fetch_model() {
  local name=$1 url=$2
  mkdir -p "models/$name"
  curl -sfL -o "models/$name/model.json" "$url/model.json?tfjs-format=file&tfhub-redirect=true"
  for shard in $(python3 -I -c "import json,sys; print(' '.join(p for g in json.load(open(sys.argv[1]))['weightsManifest'] for p in g['paths']))" "models/$name/model.json"); do
    curl -sfL -o "models/$name/$shard" "$url/$shard?tfjs-format=file&tfhub-redirect=true"
  done
}
fetch_model facemesh https://www.kaggle.com/models/mediapipe/facemesh/tfJs/default/1
fetch_model iris https://www.kaggle.com/models/mediapipe/iris/tfJs/default/2
fetch_model blazeface https://www.kaggle.com/models/tensorflow/blazeface/tfJs/default/1
python3 -I - <<'PY'
import re
path = "webgazer.js"
source = open(path).read()
models = {
    "https://tfhub.dev/mediapipe/tfjs-model/facemesh/1/default/1": "facemesh",
    "https://tfhub.dev/mediapipe/tfjs-model/iris/1/default/2": "iris",
    "https://tfhub.dev/tensorflow/tfjs-model/blazeface/1/default/1": "blazeface",
}
for url, name in models.items():
    pattern = re.escape(f'"{url}"') + r",\{fromTFHub:!0\}"
    source, count = re.subn(pattern, f'"/vendor/models/{name}/model.json"', source)
    assert count == 1, f"expected one reference to {url}, found {count}"
open(path, "w").write(source)
print("WebGazer vendored with local models")
PY
