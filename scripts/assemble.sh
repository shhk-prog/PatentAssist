#!/bin/bash
# web/src の3ファイル（template.html / parser.js / app.js）を1枚の index.html にまとめる
#   使い方: scripts/assemble.sh <出力先ファイル>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/build/web/index.html}"
mkdir -p "$(dirname "$OUT")"
perl -0777 -e '
  sub slurp { local $/; open my $f, "<:raw", $_[0] or die "$_[0]: $!"; my $s = <$f>; close $f; $s }
  my ($t, $p, $a) = map { slurp($_) } @ARGV;
  my $i = index($t, "/*PARSER*/"); die "placeholder /*PARSER*/ not found\n" if $i < 0;
  substr($t, $i, length("/*PARSER*/")) = $p;
  my $j = index($t, "/*APP*/"); die "placeholder /*APP*/ not found\n" if $j < 0;
  substr($t, $j, length("/*APP*/")) = $a;
  binmode STDOUT; print $t;
' "$ROOT/web/src/template.html" "$ROOT/web/src/parser.js" "$ROOT/web/src/app.js" > "$OUT"
echo "assembled: $OUT"
