package com.moviepicker.backend;

import javax.sql.DataSource;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class DatabaseProfilesTests {

    @Test
    void defaultsToLocalH2Database() {
        try (ConfigurableApplicationContext context = new SpringApplicationBuilder(BackendApplication.class)
                .web(WebApplicationType.NONE)
                .initializers(DatabaseProfilesTests::removeExternalProperties)
                .run()) {
            assertThat(context.getEnvironment().getDefaultProfiles()).contains("local");
            assertThat(new JdbcTemplate(context.getBean(DataSource.class))
                    .queryForObject("select 1", Integer.class)).isEqualTo(1);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"DB_URL", "DB_USER", "DB_PASSWORD"})
    void productionProfileReportsMissingDatabaseSetting(String missingSetting) {
        assertThatThrownBy(() -> new SpringApplicationBuilder(BackendApplication.class)
                .web(WebApplicationType.NONE)
                .profiles("prod")
                .properties(productionDatabaseProperties(missingSetting))
                .initializers(DatabaseProfilesTests::removeExternalProperties)
                .run())
                .hasStackTraceContaining("Required production database environment variables are missing or blank")
                .hasStackTraceContaining(missingSetting);
    }

    private static String[] productionDatabaseProperties(String missingSetting) {
        return new String[] {
                "DB_URL=" + ("DB_URL".equals(missingSetting) ? "" : "jdbc:postgresql://localhost:5432/test"),
                "DB_USER=" + ("DB_USER".equals(missingSetting) ? "" : "test"),
                "DB_PASSWORD=" + ("DB_PASSWORD".equals(missingSetting) ? "" : "test")
        };
    }

    private static void removeExternalProperties(ConfigurableApplicationContext context) {
        context.getEnvironment().getPropertySources().remove("systemEnvironment");
        context.getEnvironment().getPropertySources().remove("systemProperties");
    }
}
