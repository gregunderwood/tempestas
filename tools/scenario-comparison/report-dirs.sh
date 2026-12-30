# Where a virtual environment leaves its scenario reports. Sourced by compare.sh.

runs_dir_of() { echo "${TEMPESTAS_SANDBOX_RUNS:-$1/tools/sandbox/run}"; }

# Only a report written since this side started, so an earlier run's report is never mistaken for this one.
find_new_report_dir() {
  local checkout=$1 environment_name=$2 scenario=$3 started_marker=$4
  local reports_dir
  reports_dir="$(runs_dir_of "$checkout")/$environment_name/scenarios"
  [[ -d "$reports_dir" ]] || return 0
  find "$reports_dir" -mindepth 1 -maxdepth 1 -type d \
    -name "$scenario-*" -newer "$started_marker" | sort | tail -n 1
}
