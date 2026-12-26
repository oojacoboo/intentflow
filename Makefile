#!/usr/bin/make -f

SHELL := /bin/bash

# Runs a command in a container; nothing here runs Node on the host
run   := inf/bin/run

# package=<name> narrows a recipe to packages/<name>, examples/<name> or site
ifdef package
path    := $(or $(wildcard packages/$(package) examples/$(package)),$(filter site,$(package)),$(error No package named "$(package)"; use core, server, react, ui, mcp, coffee-shop, coffee-shop-native or site))
filter-package := --fail-if-no-match --filter @intentflow/$(package)
# The tests of ui for React Native are a Vitest project of their own
project := --project '$(package)' $(if $(filter ui,$(package)),--project ui-native)
else
path    := .
filter-package := --recursive
endif


# Test that we have the necessary binaries available
define checkExecutables
    $(foreach exec,$(1),\
		$(if $(shell command -v $(exec)),,$(error Unable to find `$(exec)` in your PATH)))
endef

test := $(call checkExecutables, docker)


# Note that all comments with two hashes(#) will be used for output with `make help`. Alignment is tricky!
.PHONY: help
help:
	@fgrep -h "##" $(MAKEFILE_LIST) | fgrep -v fgrep | sed -e 's/\\$$//' | sed -e 's/##//'

##
## IntentFlow: make targets for the packages, the example app and the website. Run `make help` to list targets.
##
## Everything runs in Docker. Where a target takes [package=], it is one of:
## core, server, react, ui, mcp, coffee-shop, coffee-shop-native, site. Without it the target covers the
## whole workspace.
##


##
## --- Setup ---------------------------------------------------------------
##

.PHONY: init
init:                              ## Build the image, install the dependencies and ask how to use the example
                                   ## │  Run it again after an update of the repo, or to answer the questions anew
	@$(MAKE) -C ./inf build-image
	@$(MAKE) install-vendors
	@$(MAKE) configure


.PHONY: configure
configure:                         ## Ask how to use the example, in your agent or in the browser, and save it in .env
                                   ## │  Each question starts at the current setting. Without a terminal it does nothing
	@inf/bin/configure


##
## --- Dependencies --------------------------------------------------------
##

.PHONY: install-vendors
install-vendors:                   ## Install dependencies into the container volumes; a second caller waits for the first
	@inf/bin/install-vendors


##
## --- Development ---------------------------------------------------------
##

.PHONY: start
start:                             ## Start the example the way `make configure` set it, and print how to use it
                                   ## │  In the browser: the shop's web page on 4100, and the server
                                   ## │  In your own agent: the server only, with the shop's API on 4101 and MCP on 4102
                                   ## │  Ports are set in .env; see .env.dist
	@$(MAKE) -C ./inf start


.PHONY: stop
stop:                              ## Stop the example apps and the website
	@$(MAKE) -C ./inf stop


.PHONY: start-native
start-native:                      ## Start Metro for the coffee shop in React Native, and print how to open it in Expo Go
                                   ## │  On port 4104, set in .env. The shop's server comes from `make start`
	@inf/bin/start-native


.PHONY: tail-log
tail-log:                          ## Follow the example app's logs
                                   ## │  Usage: make tail-log [service=server|web|site|native] [lines=100] [follow=no]
	@service="$(service)" lines="$(lines)" follow="$(follow)" inf/bin/tail-log


.PHONY: shell
shell:                             ## Open a shell in a container
	@$(run) bash


##
## --- Build ---------------------------------------------------------------
##

.PHONY: build
build:                             ## Build the packages and the example apps into dist; the website has `make build-site`
                                   ## │  Takes turns with the other recipes that build
                                   ## │  Usage: make build [package=core]
	@$(run) flock /pnpm-store/build.lock pnpm $(filter-package) run build


.PHONY: pack
pack:                              ## Build the packages and pack them into dist, to install them in an app of your own
	@$(run) flock /pnpm-store/build.lock inf/bin/pack dist


##
## --- Code quality --------------------------------------------------------
##

.PHONY: check
check:                             ## Check types, lint and test
                                   ## │  Usage: make check [package=core]
check: check-types lint test


.PHONY: check-types
check-types:                       ## Check types, *.test-d.ts type tests included; needs no build
                                   ## │  Usage: make check-types [package=core]
ifndef package
	@$(run) pnpm exec tsc --noEmit
endif
	@$(run) pnpm $(filter-package) run check-types


.PHONY: lint
lint:                              ## Lint with type information and check formatting
                                   ## │  Usage: make lint [package=core]
	@$(run) pnpm exec oxlint --type-aware --deny-warnings $(path)
	@$(run) pnpm exec oxfmt --check $(path)


.PHONY: format
format:                            ## Fix what the linter can fix, and format
                                   ## │  Usage: make format [package=core]
	@$(run) pnpm exec oxlint --type-aware --fix $(path)
	@$(run) pnpm exec oxfmt $(path)


##
## --- Testing -------------------------------------------------------------
##

.PHONY: test
test:                              ## Run the Vitest unit tests once; needs no build
                                   ## │  Usage: make test [package=core] [coverage=1]
	@$(run) pnpm exec vitest run $(project) $(if $(coverage),--coverage $(if $(package),--coverage.include='$(path)/src/**'))


.PHONY: test-filter
test-filter:                       ## Run the unit tests whose file path contains filter="..."
                                   ## │  Usage: make test-filter filter=<path text> [package=core] [name=<test name text>]
	@$(run) pnpm exec vitest run --reporter=verbose $(project) $(if $(name),--testNamePattern "$(name)") "$(or $(filter),$(error filter is required; usage: make test-filter filter=machine))"


.PHONY: test-packages
test-packages:                     ## Test the packages as they are published: packed, and installed in a new project
                                   ## │  Twice: with current versions, and with the lowest ones they support, on the lowest Node
                                   ## │  Builds them first; publishes nothing. The tests are in inf/test-packages
	@$(run) inf/bin/test-packages


.PHONY: test-e2e
test-e2e:                          ## Run the Playwright suite against the example app, which it starts itself
                                   ## │  In Chromium, unless browser= names another engine. WebKit is Safari's; all takes three times as long
                                   ## │  Usage: make test-e2e [spec=<path text>] [browser=chromium|firefox|webkit|all]
	@spec="$(spec)" browser="$(browser)" inf/bin/test-e2e


##
## --- Site ----------------------------------------------------------------
##

.PHONY: start-site
start-site:                        ## Start the website and the documentation on port 4103, reloaded on every change
                                   ## │  `make stop` stops it
	@inf/bin/start-site dev


.PHONY: build-site
build-site:                        ## Build what intentflow.ing serves into site/dist, and check its links
	@inf/bin/build-site


.PHONY: test-site
test-site:                         ## Test site/dist in a browser: the home page and the docs
                                   ## │  Run make build-site first
	@inf/bin/test-site


.PHONY: preview-site
preview-site:                      ## Serve site/dist on port 4103, as it will be deployed
	@inf/bin/start-site preview


.PHONY: check-docs
check-docs:                        ## Check the code samples, links and make commands in the docs and READMEs
                                   ## │  Usage: make check-docs [document=<path text>]; see site/README.md
	@$(run) pnpm --silent --filter @intentflow/site run check:docs $(document)


##
## --- Docker --------------------------------------------------------------
##

.PHONY: clean
clean:                             ## Remove this project's containers, volumes and image; `make init` rebuilds them
	@$(MAKE) -C ./inf clean
