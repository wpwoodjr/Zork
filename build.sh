#!/bin/sh
# Builds dist/ (installable site) and dist-artifact/. See build.py.
exec python3 "$(dirname "$0")/build.py"
