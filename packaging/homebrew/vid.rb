# Homebrew formula for the siddnikh/vid tap (github.com/siddnikh/homebrew-vid, file Formula/vid.rb).
#
# On each release, after `bun publish`:
#   1. set `url` to the new version's npm tarball
#   2. fill `sha256` with: curl -sL <url> | shasum -a 256
class Vid < Formula
  desc "Agent-first green screen video editor driven by JSON"
  homepage "https://github.com/siddnikh/vid-cli"
  url "https://registry.npmjs.org/@siddnikh/vid/-/vid-0.1.0.tgz"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"
  license "MIT"

  depends_on "ffmpeg"
  depends_on "oven-sh/bun/bun"

  def install
    bun = Formula["oven-sh/bun/bun"].opt_bin/"bun"
    system bun, "install", "--production"
    libexec.install Dir["*"], Dir[".claude"]
    (bin/"vid").write_env_script libexec/"bin/vid",
      PATH: "#{Formula["oven-sh/bun/bun"].opt_bin}:#{Formula["ffmpeg"].opt_bin}:$PATH"
  end

  test do
    assert_match "\"version\": \"#{version}\"", shell_output("#{bin}/vid version")
  end
end
