.PHONY: pytest nodetest dashboard-build-ha addon-image addon-version-check

venv:
	python3 -m venv .venv

i:
	cd addon && pip install .[dev]
	cd dashboard && npm ci
	cd cloudflare/email-worker && npm ci

pytest:
	pytest addon/tests -vvv --cov-report term

dashboard-build-ha:
	cd dashboard && VITE_SUPABASE_URL= VITE_SUPABASE_ANON_KEY= npm run build:ha

nodetest: dashboard-build-ha

addon-version-check:
	python3 -c 'import pathlib, re, tomllib; config = pathlib.Path("addon/config.yaml").read_text(); addon = re.search(r"^version:\s*([^\s]+)", config, re.MULTILINE).group(1).strip("\""); package = tomllib.loads(pathlib.Path("addon/pyproject.toml").read_text())["project"]["version"]; assert addon == package, f"addon/config.yaml ({addon}) != addon/pyproject.toml ({package})"'

addon-image: addon-version-check
	docker build --build-arg BUILD_ARCH=$$(uname -m | sed -e 's/x86_64/amd64/' -e 's/arm64/aarch64/') --build-arg BUILD_VERSION=$$(python3 -c 'import tomllib; print(tomllib.load(open("addon/pyproject.toml", "rb"))["project"]["version"])') -f addon/Dockerfile -t solaroid-addon:local .

denocheck:
	cd supabase/functions/ingest && deno check index.ts

denotest:
	cd supabase/functions/ingest && \
	SUPABASE_URL=http://localhost \
	SUPABASE_SECRET_KEYS='{"default":"test"}' \
	EMAIL_INGEST_TOKEN=test \
	EMAIL_ALLOWED_SENDER_DOMAINS=example.com \
	EMAIL_ALLOWED_SENDER_ADDRESSES=tester@example.net \
	OPENAI_API_KEY=test \
	API_URL=https://example.test/webhook \
	DAM_API_USER=test \
	DAM_API_PASS=test \
	CF_ACCESS_CLIENT_ID=test-client-id \
	CF_ACCESS_CLIENT_SECRET=test-client-secret \
	deno test \
	--allow-env=SUPABASE_URL,SUPABASE_SECRET_KEYS,EMAIL_INGEST_TOKEN,EMAIL_ALLOWED_SENDER_DOMAINS,EMAIL_ALLOWED_SENDER_ADDRESSES,OPENAI_API_KEY,OPENAI_MODEL,API_URL,DAM_API_USER,DAM_API_PASS,CF_ACCESS_CLIENT_ID,CF_ACCESS_CLIENT_SECRET

workercheck:
	cd cloudflare/email-worker && npm run check

ci: pytest nodetest addon-version-check denocheck denotest workercheck
