# Homebrew formula for the siddnikh/vid tap (github.com/siddnikh/homebrew-vid, file Formula/vid.rb).
#
# The release workflow (.github/workflows/release.yml) copies this file into the tap and
# rewrites the `url` and `sha256` lines for the published npm tarball. Keep those two
# lines in the form `  url "..."` and `  sha256 "..."` so the rewrite finds them.
class Vid < Formula
  desc "Agent-first green screen video editor driven by JSON"
  homepage "https://github.com/siddnikh/vid-cli"
  url "https://registry.npmjs.org/@siddnikh/vid/-/vid-0.2.0.tgz"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"
  license "MIT"

  depends_on "bun"
  depends_on "ffmpeg"

  def install
    # Install the runtime dependencies next to the package, inside the build directory.
    ENV["BUN_INSTALL_CACHE_DIR"] = buildpath/".bun-cache"
    system formula_opt_bin("bun")/"bun", "install", "--production", "--ignore-scripts"
    rm_r buildpath/".bun-cache"

    libexec.install Dir["*"], ".claude"
    (bin/"vid").write_env_script libexec/"bin/vid",
      PATH: "#{formula_opt_bin("bun")}:#{formula_opt_bin("ffmpeg")}:$PATH"
  end

  test do
    ENV["VID_HOME"] = testpath/"vid"
    assert_match "\"version\": \"#{version}\"", shell_output("#{bin}/vid version")
    assert_match "\"ok\": true", shell_output("#{bin}/vid doctor")
  end
end
