#!/usr/bin/env bash
# Sourced by the scripts that reach tempestas.app's host over SSM, after load_nuwa_config, with deploy-role credentials.

readonly COMMAND_POLL_ATTEMPTS=60
readonly COMMAND_POLL_INTERVAL_SECONDS=3

find_running_host() {
  aws ec2 describe-instances \
    --filters "Name=tag:$HOST_TAG_KEY,Values=$HOST_TAG_VALUE" Name=instance-state-name,Values=running \
    --query 'Reservations[].Instances[].[InstanceId,PublicIpAddress]' --output text
}

run_on_host() {
  local instance=$1 script=$2 command_id
  command_id="$(aws ssm send-command --instance-ids "$instance" --document-name AWS-RunShellScript \
    --comment "${HOST_COMMAND_COMMENT:-tempestas hub}" --parameters "$(jq -n --arg script "$script" '{commands: [$script]}')" \
    --query Command.CommandId --output text)"
  wait_for_command "$instance" "$command_id"
  aws ssm get-command-invocation --command-id "$command_id" --instance-id "$instance" \
    --query StandardOutputContent --output text
}

wait_for_command() {
  local instance=$1 command_id=$2 status poll_attempt
  for poll_attempt in $(seq "$COMMAND_POLL_ATTEMPTS"); do
    status="$(aws ssm get-command-invocation --command-id "$command_id" --instance-id "$instance" \
      --query Status --output text 2>/dev/null || echo Pending)"
    case "$status" in
      Pending | InProgress | Delayed) sleep "$COMMAND_POLL_INTERVAL_SECONDS" ;;
      Success) return ;;
      *) echo "The command on $instance ended $status after $poll_attempt checks." >&2; exit 1 ;;
    esac
  done
  echo "The command on $instance did not finish." >&2
  exit 1
}
