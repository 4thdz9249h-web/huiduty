pluginManagement {
    repositories {
        // 国内网络慢的话，把下面三行注释打开（阿里云镜像），比直连 google() 快很多
        // maven("https://maven.aliyun.com/repository/google")
        // maven("https://maven.aliyun.com/repository/gradle-plugin")
        // maven("https://maven.aliyun.com/repository/public")
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        // maven("https://maven.aliyun.com/repository/google")
        // maven("https://maven.aliyun.com/repository/public")
        google()
        mavenCentral()
    }
}

rootProject.name = "XuliaoAndroid"
include(":app")
