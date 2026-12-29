"""Fails if build/panel.zxp was not signed from the current panel/ files."""
import os, sys, zipfile
try:
    z = zipfile.ZipFile("build/panel.zxp")
    for d, _, names in os.walk("panel"):
        for n in names:
            p = os.path.join(d, n)
            assert z.read(os.path.relpath(p, "panel").replace(os.sep, "/")) == open(p, "rb").read()
except (OSError, KeyError, AssertionError):
    sys.exit("build/panel.zxp is out of date: run tools/sign-panel.sh")
