# Tizen Dashboard Loader

This is a very simple, side-loadable application for Samsung TVs.  I use it to
load a home assistant dashboard without having to deal with the full Samsung
internet application.

It is a static html page that just force redirects to my HA dashboard URL though
I may add some TV specific functionality in the future.  For now everything is
intentionally hard coded but you may find this useful as a template.  It
intentionally doesn't iframe the site though that may make sense for other
dashboards.  In my case its loading a home assistant dashboard and its more
flexible to have the loader be minimal and add a special card to the dashboard
to handle TV functionality, e.g. mouse mode, calling tizen exit on back, etc...

This repo assumes you have `tizen` and `sdb` CLI tools properly setup and in
your path.  Setting up tizen tools is an incredible level of pain and how I
did it is sort of documented in this more complication [trmnl
app](https://github.com/luscoma/trmnl-tizen).
