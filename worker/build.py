"""把 worker/src 下的模块合并成单文件 ES Module（Cloudflare multipart 上传用）。

用法：python3 build_worker.py [输出路径]
产物：<out>，默认 /tmp/w_single_check.mjs
"""
import io
import re
import sys

BASE = "/var/minis/workspace/xkb/site/worker/src/"


def load(name):
    return io.open(BASE + name, encoding="utf-8").read()


def strip_exports(code):
    code = re.sub(r"^export\s+", "", code, flags=re.M)
    return code


def strip_imports(code):
    lines = [l for l in code.split("\n") if not l.startswith("import ")]
    return "\n".join(lines)


pay = strip_exports(load("pay.js"))
rw = strip_exports(load("rewrite.js"))
ix = strip_imports(load("index.js"))
ix = ix.replace("export default {", "const handler = {")

out = (
    "// ==== pay.js ====\n" + pay
    + "\n// ==== rewrite.js ====\n" + rw
    + "\n// ==== index.js ====\n" + ix.rstrip()
    + '\n\nexport default { fetch: handler.fetch };\n'
)

dst = sys.argv[1] if len(sys.argv) > 1 else "/tmp/w_single_check.mjs"
io.open(dst, "w", encoding="utf-8").write(out)
print("wrote", dst, len(out), "bytes | imports left:", "\nimport " in out, "| export left:", "export default" in out)
