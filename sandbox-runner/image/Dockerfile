# OneSpace analysis sandbox image: Python + pandas/numpy/matplotlib/openpyxl/scipy/seaborn/scikit-learn/
# statsmodels + Arabic fonts (and automatic Arabic shaping in charts: sitecustomize.py), and the
# document renderer (Markdown/HTML → DOCX / PDF / PPTX: python-docx, python-pptx, WeasyPrint).
# Built once from official base images (needs internet at build time only). Runs are fully offline
# (--network none). Every version is pinned so a rebuild gives the same environment.
FROM python:3.12.7-slim-bookworm

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MPLBACKEND=Agg

# The shell's tools (image 8, plans/24): bash, coreutils, grep, sed, findutils are in the base already;
# gawk, jq, file, unzip and sqlite3 are added. No pager, no editor, no network tools (curl, wget).
# Arabic-capable fonts: Amiri (Naskh), KACST, DejaVu (sans with Arabic glyphs, matplotlib default),
# Noto (Naskh/Sans Arabic for documents). Pango + HarfBuzz: WeasyPrint's text shaping (Arabic joining).
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-hosny-amiri fonts-kacst fonts-dejavu-core fonts-noto-core fontconfig \
      gawk jq file unzip sqlite3 \
      libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 \
 && rm -rf /var/lib/apt/lists/* \
 && fc-cache -f

RUN pip install \
      numpy==2.1.3 \
      pandas==2.2.3 \
      matplotlib==3.9.2 \
      openpyxl==3.1.5 \
      arabic-reshaper==3.0.0 \
      python-bidi==0.6.3 \
      python-docx==1.2.0 \
      python-pptx==1.0.2 \
      weasyprint==70.0 \
      markdown-it-py==4.2.0 \
      scipy==1.14.1 \
      seaborn==0.13.2 \
      scikit-learn==1.5.2 \
      statsmodels==0.14.4 \
      xlsxwriter==3.2.0 \
      pypdf==5.1.0 \
      tabulate==0.9.0 \
      hijridate==2.5.0

# Pre-built matplotlib font cache (copied to the writable /tmp at run start; the rootfs is read-only).
RUN mkdir -p /opt/mplconfig \
 && MPLCONFIGDIR=/opt/mplconfig python -c "import matplotlib.font_manager as fm; fm._load_fontmanager(try_read_cache=False)" \
 && chmod -R a+rX /opt/mplconfig

# Unprivileged user with no home and no shell.
RUN groupadd -g 10001 sandbox && useradd -u 10001 -g 10001 -M -d /nonexistent -s /usr/sbin/nologin sandbox

COPY entry.py /opt/sandbox/entry.py
COPY helpers.py /opt/sandbox/lib/onespace.py
# Loaded before every run (PYTHONPATH): Arabic in matplotlib text is shaped and ordered automatically.
COPY sitecustomize.py /opt/sandbox/lib/sitecustomize.py
COPY render_doc.py /opt/sandbox/lib/onespace_doc.py
# The `onespace` command (image 9, plans/24 step 4): search, connectors and fetching a file left out of
# /workspace, through the command's bridge; on PATH for the shell. Python only, no new dependency.
COPY onespace_cli.py /opt/sandbox/bin/onespace
RUN chmod -R a+rX /opt/sandbox && chmod 755 /opt/sandbox/bin/onespace && ln -s /opt/sandbox/bin/onespace /usr/local/bin/onespace

# What this image is, read by the runner from the image itself (`docker image inspect`), not from its
# tag: the version (bump it when the image's contract with the runner changes) and what it can do
# ("checks": entry.py's isolation check; "bridge": the /bridge socket for made tools; "sessions":
# `entry.py --session`, a container that keeps its variables between runs, plans/23 step 3; "exec": a
# session also runs shell commands in its /workspace and syncs files there, plans/24 step 1; "cli": the
# `onespace` command over the bridge, and scripts take their arguments as JSON, plans/24 step 4). /health
# reports both, and the app says "out of date" when they are older than it needs.
LABEL onespace.sandbox.version="9" \
      onespace.sandbox.features="checks bridge sessions exec cli"

USER 10001:10001
WORKDIR /tmp
ENTRYPOINT ["python", "-I", "-B", "/opt/sandbox/entry.py"]
