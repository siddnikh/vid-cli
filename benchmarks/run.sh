#!/bin/zsh
# One benchmark session: headless Claude Code edits the same footage, with or without vid.
# usage: benchmarks/run.sh <vid|plain> <n>   (inputs from benchmarks/make-inputs.sh)
set -e
R=${0:A:h}
REPO=${R:h}
WORK=${BENCH_DIR:-${TMPDIR:-/tmp}/vid-bench}
ARM=$1; N=$2; W=$WORK/runs/$ARM-$N
rm -rf $W; mkdir -p $W; cp $WORK/inputs/* $W/
if [[ $ARM == vid ]]; then
  export PATH="$REPO/bin:$PATH"
  export VID_HOME="$W/.vidhome"
  mkdir -p $W/.claude/skills && cp -r $REPO/.claude/skills/edit-video $W/.claude/skills/
  printf 'The `vid` video editing CLI is installed (run `vid help`). Its manual for agents is %s/AGENTS.md; read it before editing.\n' "$REPO" > $W/CLAUDE.md
fi
cd $W
START=$(python3 -c 'import time;print(time.time())')
/usr/bin/time -l claude -p "$(cat $R/task.txt)" --output-format stream-json --verbose --no-session-persistence \
  --allowedTools "Bash Read Write Edit Glob Grep" --permission-mode acceptEdits --max-budget-usd 8 \
  > $W/trace.jsonl 2> $W/time.txt < /dev/null || true
tail -1 $W/trace.jsonl > $W/result.json
END=$(python3 -c 'import time;print(time.time())')
python3 -c "print(round($END-$START,1))" > $W/wall.txt
echo "done $ARM-$N"
