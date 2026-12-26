#!/usr/bin/env bash
# Gets the images of the Supabase stack in the background, all at once, while the job installs the rest.
# This only saves time. An image that is missing here, or that could not be had, is fetched by "supabase start" itself.
# The CLI says which versions it uses; the version of the CLI is the one in run-supabase-tests.sh and web/tests/flows.sh.
set -u
cli=$(sed -n 's/^cli=(npx --yes \(supabase@[0-9.]*\))$/\1/p' "$(dirname "${BASH_SOURCE[0]}")/run-supabase-tests.sh")
dir=$(mktemp -d) # the CLI writes a folder of its own where it runs
images=$(npx --yes "$cli" --workdir "$dir" services -o json |
  jq -r '.[] | (.name | sub(".*/"; "")) as $name | select($name | IN("studio", "postgres-meta", "logflare", "supavisor") | not) | "public.ecr.aws/supabase/\($name):\(.local)"')
for image in $images; do
  nohup docker pull --quiet "$image" >/dev/null 2>&1 &
  echo "getting $image"
done
exit 0
