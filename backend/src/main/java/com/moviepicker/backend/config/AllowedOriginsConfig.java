package com.moviepicker.backend.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.net.URI;
import java.util.Arrays;
import java.util.List;

@Configuration
public class AllowedOriginsConfig {

    @Bean("allowedFrontendOrigins")
    public List<String> allowedFrontendOrigins(@Value("${app.allowed-origins}") String configuredOrigins) {
        List<String> origins = Arrays.stream(configuredOrigins.split(",", -1))
                .map(String::trim)
                .toList();

        if (origins.isEmpty() || origins.stream().anyMatch(String::isEmpty)) {
            throw new IllegalArgumentException("app.allowed-origins must contain comma-separated origins");
        }

        origins.forEach(AllowedOriginsConfig::validateOrigin);
        return origins;
    }

    private static void validateOrigin(String origin) {
        URI uri;
        try {
            uri = URI.create(origin);
        } catch (IllegalArgumentException exception) {
            throw new IllegalArgumentException("Invalid frontend origin: " + origin, exception);
        }

        if ("*".equals(origin) || !("http".equals(uri.getScheme()) || "https".equals(uri.getScheme()))
                || uri.getHost() == null || uri.getRawUserInfo() != null || uri.getRawQuery() != null
                || uri.getRawFragment() != null || uri.getPort() > 65535
                || (uri.getRawPath() != null && !uri.getRawPath().isEmpty())) {
            throw new IllegalArgumentException("Invalid frontend origin: " + origin);
        }
    }
}
