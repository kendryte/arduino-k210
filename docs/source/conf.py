# Configuration file for the Sphinx documentation builder.
#
# For the full list of built-in configuration values, see the documentation:
# https://www.sphinx-doc.org/en/master/usage/configuration.html

import sys, os

sys.path.append(os.path.abspath('exts'))

# -- Project information -----------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#project-information

project = 'K210 Arduino'
copyright = '2025 嘉楠 | ' + '京ICP备2025124317号 | 京公网安备11010802045870号'
# author = 'Canaan'
# release = '0.1'

# -- General configuration ---------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#general-configuration

extensions = [
   'report_bug_button',
   'sphinx_copybutton',
    'myst_parser',
    'sphinx_multiversion',
    'sphinxcontrib.mermaid'
]
source_suffix = {
    '.rst': 'restructuredtext',
    '.md': 'markdown',
}
html_title = 'K210 Arduino'
templates_path = ['_templates']
exclude_patterns = []

language = 'zh_CN'

# -- Options for HTML output -------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#options-for-html-output

# myst_heading_anchors = 4
# suppress_warnings = []

html_copy_source = False
html_show_sourcelink = False

html_favicon = 'favicon.ico'

# html_show_sphinx = False

html_theme = "sphinx_book_theme"
html_static_path = ['_static']
# if want to add top nav for canann, enable this.
html_css_files = ['custom-theme.css', 'auto-nums.css', 'kdocs-ai-assistant.css']

html_js_files = [
    'transform.js'
]

default_dark_mode = True

# 固定使用亮色主题，不随浏览器/系统暗色模式自动切换。
# 配合 _static/custom-theme.css 里隐藏掉的 .theme-switch-button 按钮，
# 两者必须同时配置：只隐藏按钮而不固定 default_mode 的话，系统是暗色模式的访客
# 页面会被动显示为暗色，却没有按钮能再切回亮色。
#
# kdocs_ai_chip / kdocs_ai_sdk：AI 助手（小K）固定上下文，由
# _templates/layout.html 读取注入 window.KDOCS_AI_FIXED_CONTEXT，
# 本项目内容固定是 K210 Arduino SDK，直接指定可以避免机器人反问，
# 提高回答准确性（bbs-frontend 仓库 docs/站点对接文档.md 第
# 4.3/11.1节）。
html_context = {
    "default_mode": "light",
    "kdocs_ai_chip": "k210",
    "kdocs_ai_sdk": "arduino",
}

smv_tag_whitelist = r'^\d+\.\d+$'
# hm 分支和 main 分支内容完全相同(指向同一个commit)，多构建一份是重复
# 劳动，只保留 main 分支参与多版本文档构建。
smv_branch_whitelist = r'^main$'
# PR 触发时 actions/checkout 会以 detached HEAD 签出 refs/pull/NN/merge，
# 本地不存在名为 main 的分支，只有 refs/remotes/origin/main。
# sphinx-multiversion 默认不扫描远程分支(smv_remote_whitelist=None)，
# 必须显式允许 origin 远程，否则会报 "No matching refs found!"。
smv_remote_whitelist = r'^origin$'

html_theme_options = {
    "repository_url": "https://github.com/kendryte/arduino-k210",
    'collapse_navigation': True,
    'use_repository_button': True,
    'navigation_depth': 7,
    "show_navbar_depth": 2,
    "primary_sidebar_end": ["versionsFlex.html"],
    "footer_start": ["Fleft.html"],
	"footer_center": ["Footer.html"],
	"footer_end" : ["Fright.html"],
    "navbar_start" : ['logo.html'],
    "navbar_center" : ['nav.html'],
    "navbar_end" : ['login.html'],
    "article_footer_items": ["content.html"]
    # Bug 反馈按钮已改为通过 exts/report_bug_button.py 这个 Sphinx 扩展，
    # 用 header_buttons 配置机制追加到 article-header-buttons.html 生成的
    # 按钮组里（和下载/全屏/源码按钮同一套渲染逻辑），不再需要单独的模板文件，
    # 因此这里恢复为主题默认值即可。
}
if language == 'en':
    html_theme_options["footer_start"] = ["FleftEn.html"]
    html_theme_options["footer_center"] = ["FooterEn.html"]
    html_theme_options["footer_end"] = ["FrightEn.html"]

# Style
pygments_style = "sphinx"