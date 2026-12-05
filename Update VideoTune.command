#!/bin/sh
# Double-click on a Mac to update VideoTune to the latest GitHub release.
# Linux: run `sh update/update.sh` from this folder instead.
{
  /bin/sh "$(dirname "$0")/update/update.sh"
  status=$?
  printf '\nPress Return to close this window.'
  read -r _
  exit $status
}
