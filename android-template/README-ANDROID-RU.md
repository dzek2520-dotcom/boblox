# Android-проект Boblox

Эта папка содержит HTML-игру в `app/src/main/assets/www/` и минимальную Android WebView-оболочку. APK собирается действием GitHub Actions при push или вручную через **Actions → Build Boblox APK → Run workflow**. Заберите `boblox-game-debug-apk` из Artifacts.

APK — debug-сборка для тестирования и установки вручную. Она не подписана release-ключом Google Play. Для публикации в магазине нужны собственный keystore, защищённые secrets и отдельная release-конфигурация. Онлайн-функции самой игры должны использовать HTTPS/WSS; мост комнат веб-сайта в APK не встраивается.
