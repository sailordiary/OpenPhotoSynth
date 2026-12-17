"""Run Playwright against a disposable library, regardless of workstation .env settings."""

import os
from tempfile import TemporaryDirectory

import uvicorn

if __name__ == "__main__":
    with TemporaryDirectory(prefix="openphotosynth-e2e-") as library:
        # Set this before the API imports store. Worker subprocesses inherit it.
        os.environ["PHOTOSYNTH_DATA"] = library
        uvicorn.run("apps.api.main:app", host="127.0.0.1", port=8878, access_log=False)
