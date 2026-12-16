class KiteCtx < Formula
  desc "Zero-ML Rust + SQLite context optimization engine and compact MCP server for AI coding agents"
  homepage "https://github.com/kite-code/kite-ctx"
  version "0.3.0"
  license "Apache-2.0"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/kite-code/kite-ctx/releases/download/v#{version}/kite-ctx-aarch64-apple-darwin.tar.gz"
      sha256 "REPLACE_WITH_DARWIN_ARM64_SHA256"
    else
      url "https://github.com/kite-code/kite-ctx/releases/download/v#{version}/kite-ctx-x86_64-apple-darwin.tar.gz"
      sha256 "REPLACE_WITH_DARWIN_X64_SHA256"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/kite-code/kite-ctx/releases/download/v#{version}/kite-ctx-aarch64-unknown-linux-gnu.tar.gz"
      sha256 "REPLACE_WITH_LINUX_ARM64_SHA256"
    else
      url "https://github.com/kite-code/kite-ctx/releases/download/v#{version}/kite-ctx-x86_64-unknown-linux-gnu.tar.gz"
      sha256 "REPLACE_WITH_LINUX_X64_SHA256"
    end
  end

  def install
    bin.install "kite-ctx"
  end

  test do
    assert_match "kite-ctx", shell_output("#{bin}/kite-ctx --version")
  end
end
